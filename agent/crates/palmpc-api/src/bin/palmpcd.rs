use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use palmpc_api::audit::AuditLog;
use palmpc_api::config::Config;
use palmpc_api::identity::Identity;
use palmpc_api::registry::DeviceRegistry;
use palmpc_api::routes::AppState;
use palmpc_api::server;
use palmpc_api::tls::server_config;
use palmpc_core::jobs::JobManager;
use palmpc_core::upload::UploadManager;
use tokio::net::TcpListener;

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn state_dir() -> PathBuf {
    std::env::var_os("PALMPC_STATE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".local/share/palmpc"))
}

fn config_path() -> PathBuf {
    let mut args = std::env::args().skip(1);
    let mut path = home_dir().join(".config/palmpc/config.toml");
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--config" => {
                if let Some(value) = args.next() {
                    path = PathBuf::from(value);
                } else {
                    eprintln!("palmpcd: --config requires a path");
                    std::process::exit(2);
                }
            }
            "--help" | "-h" => {
                println!("usage: palmpcd [--config PATH]");
                std::process::exit(0);
            }
            "--version" | "-V" => {
                println!("palmpcd {}", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            other => {
                eprintln!("palmpcd: unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }
    path
}

fn hostname() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "palmPC".to_owned())
}

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("palmpcd: {err}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config_path = config_path();
    let config = Config::load(&config_path)?;
    let roots = config.open_roots()?;
    let root_order: Vec<String> = config.roots.iter().map(|root| root.id.clone()).collect();
    let state_dir = state_dir();
    let identity = Identity::load_or_create(&state_dir, "palmpcd")?;
    let registry = Arc::new(DeviceRegistry::load(state_dir.join("devices.json"))?);
    let uploads = Arc::new(UploadManager::new(
        state_dir.join("uploads"),
        roots.clone(),
    )?);
    let jobs = Arc::new(JobManager::new(roots.clone()));
    let audit = Arc::new(AuditLog::new(state_dir.join("audit.jsonl"))?);
    let state = AppState {
        agent_id: identity.fingerprint.device_id().as_str().to_owned(),
        agent_name: hostname(),
        roots,
        root_order,
        uploads,
        jobs,
        registry: registry.clone(),
        audit: Some(audit),
    };
    let tls = server_config(identity.cert_chain, identity.key, registry.clone())?;
    let listener = TcpListener::bind(&config.network.listen).await?;
    let addr = listener.local_addr()?;
    println!(
        "palmpcd listening on https://{addr} fp={} agent_id={}",
        identity.fingerprint.to_base64url(),
        state.agent_id
    );
    {
        let uploads = state.uploads.clone();
        let jobs = state.jobs.clone();
        tokio::spawn(async move {
            palmpc_api::inhibitor::run(uploads, jobs).await;
        });
    }
    {
        let networks = config.network.networks.clone();
        let agent_id = state.agent_id.clone();
        let port = addr.port();
        tokio::spawn(async move {
            if let Err(err) = palmpc_api::discovery::run(networks, agent_id, port).await {
                eprintln!("discovery disabled: {err}");
            }
        });
    }
    tokio::select! {
        result = server::serve(listener, tls, registry, state) => result?,
        _ = shutdown_signal() => {
            println!("palmpcd shutting down");
        }
    }
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut terminate = signal(SignalKind::terminate()).expect("install SIGTERM handler");
        let mut interrupt = signal(SignalKind::interrupt()).expect("install SIGINT handler");
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
