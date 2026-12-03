//! Persistent laptop TLS identity.

use std::fs::{self, OpenOptions};
use std::io::{self, BufReader, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;

use rcgen::{generate_simple_self_signed, CertifiedKey};
use rustls::pki_types::{CertificateDer, PrivateKeyDer};

use crate::tls::Fingerprint;

pub struct Identity {
    pub cert_chain: Vec<CertificateDer<'static>>,
    pub key: PrivateKeyDer<'static>,
    pub fingerprint: Fingerprint,
}

impl Identity {
    pub fn load_or_create(dir: impl AsRef<Path>, name: &str) -> io::Result<Self> {
        let dir = dir.as_ref();
        fs::create_dir_all(dir)?;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        let cert_path = dir.join("agent.crt");
        let key_path = dir.join("agent.key");
        let cert_exists = cert_path.exists();
        let key_exists = key_path.exists();
        if cert_exists != key_exists {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "agent certificate and key must both exist or both be missing",
            ));
        }
        if !cert_exists {
            let CertifiedKey { cert, key_pair } =
                generate_simple_self_signed(vec![name.to_owned()]).map_err(io::Error::other)?;
            let cert_pem = cert.pem();
            let key_pem = key_pair.serialize_pem();
            let mut options = OpenOptions::new();
            options.write(true).create_new(true).mode(0o600);
            let mut key_file = options.open(&key_path)?;
            key_file.write_all(key_pem.as_bytes())?;
            key_file.sync_all()?;
            fs::write(&cert_path, cert_pem)?;
        }

        let key_meta = fs::metadata(&key_path)?;
        if key_meta.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "agent private key permissions are wider than 0600",
            ));
        }
        let cert_bytes = fs::read(&cert_path)?;
        let cert_chain: Vec<CertificateDer<'static>> =
            rustls_pemfile::certs(&mut BufReader::new(cert_bytes.as_slice()))
                .collect::<Result<_, _>>()
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        let first = cert_chain
            .first()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "empty certificate"))?;
        let fingerprint = Fingerprint::from_cert_der(first)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        let key_bytes = fs::read(&key_path)?;
        let key = rustls_pemfile::private_key(&mut BufReader::new(key_bytes.as_slice()))
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing private key"))?;
        Ok(Self {
            cert_chain,
            key,
            fingerprint,
        })
    }
}
