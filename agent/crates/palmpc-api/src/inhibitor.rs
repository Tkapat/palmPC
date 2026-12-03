//! logind sleep inhibitor held while transfers or jobs are active.
//!
//! The inhibitor is the fd returned by `org.freedesktop.login1.Manager.Inhibit`.
//! logind releases the lock when that fd closes, including when the process dies,
//! so a daemon restart or crash can never leave an orphaned inhibitor behind.

use std::sync::Arc;
use std::time::Duration;

use palmpc_core::jobs::JobManager;
use palmpc_core::upload::UploadManager;
use zbus::blocking::Connection;
use zbus::zvariant::OwnedFd;

type InhibitGuard = (Connection, OwnedFd);

fn acquire() -> zbus::Result<InhibitGuard> {
    let connection = Connection::system()?;
    let reply = connection.call_method(
        Some("org.freedesktop.login1"),
        "/org/freedesktop/login1",
        Some("org.freedesktop.login1.Manager"),
        "Inhibit",
        &("sleep", "palmpcd", "palmpc transfer in progress", "block"),
    )?;
    let fd: OwnedFd = reply.body().deserialize()?;
    Ok((connection, fd))
}

pub async fn run(uploads: Arc<UploadManager>, jobs: Arc<JobManager>) {
    let mut guard: Option<InhibitGuard> = None;
    let mut warned = false;
    let mut idle_rounds = 0u8;
    loop {
        let active = uploads.has_active() || jobs.has_active();
        if active {
            idle_rounds = 0;
            if guard.is_none() {
                match tokio::task::spawn_blocking(acquire).await {
                    Ok(Ok(acquired)) => {
                        guard = Some(acquired);
                        warned = false;
                    }
                    Ok(Err(err)) => {
                        if !warned {
                            eprintln!("sleep inhibitor unavailable: {err}");
                            warned = true;
                        }
                    }
                    Err(err) => {
                        if !warned {
                            eprintln!("sleep inhibitor task failed: {err}");
                            warned = true;
                        }
                    }
                }
            }
        } else if guard.is_some() {
            // Require two consecutive idle ticks so a transient gap between
            // chunks does not drop the lock.
            idle_rounds = idle_rounds.saturating_add(1);
            if idle_rounds >= 2 {
                // Dropping the fd releases the logind lock.
                guard = None;
                idle_rounds = 0;
            }
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}
