//! Mutual-TLS accept loop and device identity extraction.
//!
//! TLS 1.3 only. A client certificate is mandatory, and its SPKI SHA-256 must
//! be present in the device registry or the handshake is refused. The registry
//! is also consulted again for every request through
//! [`AuthorizedConnection::recheck`], so revocation cuts live connections.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::future::Future;
use std::net::IpAddr;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, WebPkiSupportedAlgorithms};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{DigitallySignedStruct, DistinguishedName, ServerConfig, SignatureScheme};
use sha2::{Digest, Sha256};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::server::TlsStream;
use tokio_rustls::TlsAcceptor;
use x509_parser::parse_x509_certificate;

use base64::Engine;

/// Errors while parsing a certificate or extracting its SPKI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CertError {
    Parse(String),
    TrailingData,
}

impl fmt::Display for CertError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CertError::Parse(message) => write!(f, "invalid certificate: {message}"),
            CertError::TrailingData => f.write_str("trailing data after certificate"),
        }
    }
}

impl std::error::Error for CertError {}

/// SHA-256 of the SubjectPublicKeyInfo DER.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Fingerprint([u8; 32]);

impl Fingerprint {
    pub fn from_spki(spki_der: &[u8]) -> Self {
        Self(Sha256::digest(spki_der).into())
    }

    pub fn from_cert_der(cert_der: &CertificateDer<'_>) -> Result<Self, CertError> {
        let (rest, cert) = parse_x509_certificate(cert_der.as_ref())
            .map_err(|err| CertError::Parse(err.to_string()))?;
        if !rest.is_empty() {
            return Err(CertError::TrailingData);
        }
        Ok(Self::from_spki(cert.tbs_certificate.subject_pki.raw))
    }

    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    /// base64url without padding, as used on the wire.
    pub fn to_base64url(&self) -> String {
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(self.0)
    }

    pub fn to_hex(&self) -> String {
        let mut out = String::with_capacity(64);
        for byte in self.0 {
            use std::fmt::Write as _;
            let _ = write!(out, "{byte:02x}");
        }
        out
    }

    pub fn device_id(&self) -> DeviceId {
        DeviceId::from_fingerprint(self)
    }
}

impl fmt::Debug for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("Fingerprint")
            .field(&self.to_base64url())
            .finish()
    }
}

impl fmt::Display for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_base64url())
    }
}

/// Stable per-device identifier: the first 16 hex chars of the SPKI hash.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct DeviceId(String);

impl DeviceId {
    pub fn from_fingerprint(fingerprint: &Fingerprint) -> Self {
        let hex = fingerprint.to_hex();
        Self(hex[..16].to_owned())
    }

    pub fn from_hex(value: &str) -> Option<Self> {
        if value.len() == 16 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            Some(Self(value.to_ascii_lowercase()))
        } else {
            None
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for DeviceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("DeviceId").field(&self.0).finish()
    }
}

impl fmt::Display for DeviceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Registry lookup used by the TLS verifier and per-request re-checks.
pub trait TrustedDevices: fmt::Debug + Send + Sync {
    fn is_trusted(&self, fingerprint: &Fingerprint) -> bool;
}

impl TrustedDevices for HashSet<Fingerprint> {
    fn is_trusted(&self, fingerprint: &Fingerprint) -> bool {
        self.contains(fingerprint)
    }
}

/// Client certificate verifier that accepts only registered device SPKIs.
#[derive(Debug)]
pub struct RegistryVerifier {
    registry: Arc<dyn TrustedDevices>,
    algs: WebPkiSupportedAlgorithms,
}

impl RegistryVerifier {
    pub fn new(registry: Arc<dyn TrustedDevices>, algs: WebPkiSupportedAlgorithms) -> Self {
        Self { registry, algs }
    }
}

impl ClientCertVerifier for RegistryVerifier {
    fn offer_client_auth(&self) -> bool {
        true
    }

    fn client_auth_mandatory(&self) -> bool {
        true
    }

    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        let fingerprint = Fingerprint::from_cert_der(end_entity)
            .map_err(|err| rustls::Error::General(format!("bad client certificate: {err}")))?;
        if self.registry.is_trusted(&fingerprint) {
            Ok(ClientCertVerified::assertion())
        } else {
            Err(rustls::Error::General("untrusted device".into()))
        }
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::General(
            "TLS 1.2 is disabled; only TLS 1.3 is accepted".into(),
        ))
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

/// Build a TLS 1.3-only server config for the pairing listener.
///
/// The pairing port must not request a client certificate; the phone proves its
/// key only after pairing through mTLS on the main port.
pub fn pairing_server_config(
    cert_chain: Vec<CertificateDer<'static>>,
    key: PrivateKeyDer<'static>,
) -> Result<Arc<ServerConfig>, rustls::Error> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_no_client_auth()
        .with_single_cert(cert_chain, key)?;
    Ok(Arc::new(config))
}

/// Build a TLS 1.3-only server config with mandatory, registry-checked mTLS.
pub fn server_config(
    cert_chain: Vec<CertificateDer<'static>>,
    key: PrivateKeyDer<'static>,
    registry: Arc<dyn TrustedDevices>,
) -> Result<Arc<ServerConfig>, rustls::Error> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let algs = provider.signature_verification_algorithms;
    let verifier = Arc::new(RegistryVerifier::new(registry, algs));
    let config = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_client_cert_verifier(verifier)
        .with_single_cert(cert_chain, key)?;
    Ok(Arc::new(config))
}

/// A completed mTLS handshake with the peer's identity.
pub struct AuthorizedConnection {
    stream: TlsStream<TcpStream>,
    device_id: DeviceId,
    fingerprint: Fingerprint,
}

impl AuthorizedConnection {
    pub fn device_id(&self) -> &DeviceId {
        &self.device_id
    }

    pub fn fingerprint(&self) -> &Fingerprint {
        &self.fingerprint
    }

    /// Re-check the live registry. Call this before serving each request.
    pub fn recheck(&self, registry: &dyn TrustedDevices) -> bool {
        registry.is_trusted(&self.fingerprint)
    }

    pub fn stream_mut(&mut self) -> &mut TlsStream<TcpStream> {
        &mut self.stream
    }

    pub fn into_stream(self) -> TlsStream<TcpStream> {
        self.stream
    }
}

#[derive(Debug)]
pub enum TlsError {
    Io(std::io::Error),
    NoPeerCertificate,
    BadCertificate(CertError),
    UntrustedDevice,
}

impl fmt::Display for TlsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TlsError::Io(err) => write!(f, "TLS I/O error: {err}"),
            TlsError::NoPeerCertificate => f.write_str("client did not present a certificate"),
            TlsError::BadCertificate(err) => write!(f, "bad client certificate: {err}"),
            TlsError::UntrustedDevice => f.write_str("client certificate is not registered"),
        }
    }
}

impl std::error::Error for TlsError {}

impl From<std::io::Error> for TlsError {
    fn from(err: std::io::Error) -> Self {
        TlsError::Io(err)
    }
}

impl From<CertError> for TlsError {
    fn from(err: CertError) -> Self {
        TlsError::BadCertificate(err)
    }
}

/// Complete a server-side handshake and extract a [`DeviceId`].
pub async fn accept_connection(
    acceptor: &TlsAcceptor,
    tcp: TcpStream,
    registry: &dyn TrustedDevices,
) -> Result<AuthorizedConnection, TlsError> {
    let stream = acceptor.accept(tcp).await?;
    let fingerprint = {
        let (_, connection) = stream.get_ref();
        let certificate = connection
            .peer_certificates()
            .and_then(|certs| certs.first())
            .ok_or(TlsError::NoPeerCertificate)?;
        Fingerprint::from_cert_der(certificate)?
    };
    if !registry.is_trusted(&fingerprint) {
        return Err(TlsError::UntrustedDevice);
    }
    Ok(AuthorizedConnection {
        stream,
        device_id: DeviceId::from_fingerprint(&fingerprint),
        fingerprint,
    })
}

const HANDSHAKE_WINDOW: Duration = Duration::from_secs(60);
const HANDSHAKE_MAX_FAILURES: u32 = 20;
const HANDSHAKE_BLOCK: Duration = Duration::from_secs(300);

/// Per-source-IP failed-handshake limiter shared by every TLS listener.
///
/// The spec pins the policy: 20 failures in a 60 s window from one IP block that
/// IP for 5 minutes. Both the main mTLS port (47820) and the pairing port
/// (47822) use the same rule.
#[derive(Default)]
pub struct HandshakeLimiter {
    entries: Mutex<HashMap<IpAddr, FailureEntry>>,
}

#[derive(Default)]
struct FailureEntry {
    window_start: Option<Instant>,
    failures: u32,
    blocked_until: Option<Instant>,
}

impl HandshakeLimiter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether a new connection from `ip` may attempt a handshake.
    pub fn allowed(&self, ip: IpAddr) -> bool {
        let now = Instant::now();
        let mut entries = self.entries.lock().expect("handshake limiter");
        let entry = entries.entry(ip).or_default();
        if let Some(blocked) = entry.blocked_until {
            if now < blocked {
                return false;
            }
            entry.blocked_until = None;
            entry.failures = 0;
            entry.window_start = None;
        }
        true
    }

    /// Record one failed handshake from `ip`, arming the block when the limit
    /// is reached.
    pub fn record_failure(&self, ip: IpAddr) {
        let now = Instant::now();
        let mut entries = self.entries.lock().expect("handshake limiter");
        let entry = entries.entry(ip).or_default();
        match entry.window_start {
            Some(start) if now.duration_since(start) < HANDSHAKE_WINDOW => {
                entry.failures = entry.failures.saturating_add(1);
            }
            _ => {
                entry.window_start = Some(now);
                entry.failures = 1;
            }
        }
        if entry.failures >= HANDSHAKE_MAX_FAILURES {
            entry.blocked_until = Some(now + HANDSHAKE_BLOCK);
        }
    }
}

/// Manual accept loop. Each accepted connection is handed to `handler` only
/// after a successful registry-verified mTLS handshake.
pub async fn accept_loop<F, Fut>(
    listener: TcpListener,
    acceptor: TlsAcceptor,
    registry: Arc<dyn TrustedDevices>,
    handler: F,
) -> std::io::Result<()>
where
    F: Fn(AuthorizedConnection) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let handler = Arc::new(handler);
    let failures = Arc::new(HandshakeLimiter::new());
    loop {
        let (tcp, peer) = listener.accept().await?;
        let ip = peer.ip();
        if !failures.allowed(ip) {
            drop(tcp);
            continue;
        }
        let acceptor = acceptor.clone();
        let registry = Arc::clone(&registry);
        let handler = Arc::clone(&handler);
        let failures = Arc::clone(&failures);
        tokio::spawn(async move {
            match accept_connection(&acceptor, tcp, registry.as_ref()).await {
                Ok(connection) => handler(connection).await,
                Err(_err) => {
                    failures.record_failure(ip);
                    // Rejected before any handler runs. Never log certificate data.
                }
            }
        });
    }
}

/// Test-client helper: a server certificate verifier pinned to one SPKI.
///
/// This is used by tests and the reference client shape; product clients must
/// pin the laptop fingerprint the same way.
#[derive(Debug)]
pub struct PinnedServerVerifier {
    expected: Fingerprint,
    algs: WebPkiSupportedAlgorithms,
}

impl PinnedServerVerifier {
    pub fn new(expected: Fingerprint, algs: WebPkiSupportedAlgorithms) -> Self {
        Self { expected, algs }
    }
}

impl ServerCertVerifier for PinnedServerVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let fingerprint = Fingerprint::from_cert_der(end_entity)
            .map_err(|err| rustls::Error::General(format!("bad server certificate: {err}")))?;
        if fingerprint == self.expected {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General("server fingerprint mismatch".into()))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handshake_limiter_blocks_only_the_offending_ip() {
        let limiter = HandshakeLimiter::new();
        let offender: IpAddr = "192.0.2.1".parse().unwrap();
        let bystander: IpAddr = "192.0.2.2".parse().unwrap();

        for _ in 0..HANDSHAKE_MAX_FAILURES {
            assert!(limiter.allowed(offender));
            limiter.record_failure(offender);
        }

        assert!(!limiter.allowed(offender));
        assert!(limiter.allowed(bystander));
    }
}
