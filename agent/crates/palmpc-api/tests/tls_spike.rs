//! T9 spike: TLS 1.3 mutual auth with a registry-pinned client certificate.
//!
//! Run with `cargo test -p palmpc-api --test tls_spike -- --nocapture` to see
//! the rejection diagnostics.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use base64::Engine;
use palmpc_api::tls::{
    accept_connection, accept_loop, server_config, DeviceId, Fingerprint, PinnedServerVerifier,
    TrustedDevices,
};
use rcgen::{generate_simple_self_signed, CertifiedKey};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName};
use rustls::ClientConfig;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::client::TlsStream as ClientTlsStream;
use tokio_rustls::{TlsAcceptor, TlsConnector};

type ClientIdentity = (Vec<CertificateDer<'static>>, PrivateKeyDer<'static>);

fn make_cert(name: &str) -> (CertificateDer<'static>, PrivateKeyDer<'static>, Fingerprint) {
    let CertifiedKey { cert, key_pair } =
        generate_simple_self_signed(vec![name.to_owned()]).expect("generate cert");
    let cert = cert.der().clone();
    let key: PrivateKeyDer<'static> = PrivatePkcs8KeyDer::from(key_pair.serialize_der()).into();
    let fingerprint = Fingerprint::from_cert_der(&cert).expect("fingerprint");
    (cert, key, fingerprint)
}

fn client_config(server: &Fingerprint, identity: Option<ClientIdentity>) -> Arc<ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let algs = provider.signature_verification_algorithms;
    let verifier = Arc::new(PinnedServerVerifier::new(*server, algs));
    let builder = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("TLS 1.3")
        .dangerous()
        .with_custom_certificate_verifier(verifier);
    let config = match identity {
        Some((chain, key)) => builder
            .with_client_auth_cert(chain, key)
            .expect("client cert"),
        None => builder.with_no_client_auth(),
    };
    Arc::new(config)
}

async fn connect(
    addr: SocketAddr,
    server: &Fingerprint,
    identity: Option<ClientIdentity>,
) -> std::io::Result<ClientTlsStream<TcpStream>> {
    let tcp = TcpStream::connect(addr).await?;
    let connector = TlsConnector::from(client_config(server, identity));
    let name = ServerName::try_from("localhost").expect("server name");
    tokio::time::timeout(Duration::from_secs(5), connector.connect(name, tcp))
        .await
        .expect("handshake timeout")
}

async fn read_after_connect(
    result: std::io::Result<ClientTlsStream<TcpStream>>,
) -> (bool, Option<String>) {
    match result {
        Err(err) => {
            eprintln!("handshake failed as expected: {err}");
            (true, None)
        }
        Ok(mut stream) => {
            let mut buffer = Vec::new();
            match stream.read_to_end(&mut buffer).await {
                Ok(_) if buffer.is_empty() => {
                    eprintln!(
                        "handshake completed but server sent no data; rejected before handler"
                    );
                    (true, None)
                }
                Ok(_) => (false, Some(String::from_utf8_lossy(&buffer).into_owned())),
                Err(err) => {
                    eprintln!("connection failed after handshake as expected: {err}");
                    (true, None)
                }
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registered_client_succeeds_unknown_and_missing_clients_fail_handshake() {
    let (server_cert, server_key, server_fp) = make_cert("localhost");
    let (known_cert, known_key, known_fp) = make_cert("known-phone");
    let (unknown_cert, unknown_key, unknown_fp) = make_cert("unknown-phone");
    assert_ne!(known_fp, unknown_fp);

    let registry: Arc<dyn TrustedDevices> = Arc::new(HashSet::from([known_fp]));
    let accepted = Arc::new(AtomicUsize::new(0));

    let config = server_config(vec![server_cert], server_key, registry.clone()).unwrap();
    let acceptor = TlsAcceptor::from(config);
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn({
        let accepted = Arc::clone(&accepted);
        async move {
            let _ = accept_loop(listener, acceptor, registry, move |mut connection| {
                let accepted = Arc::clone(&accepted);
                async move {
                    accepted.fetch_add(1, Ordering::SeqCst);
                    let device = connection.device_id().to_string();
                    let _ = connection.stream_mut().write_all(device.as_bytes()).await;
                    let _ = connection.stream_mut().shutdown().await;
                }
            })
            .await;
        }
    });

    let known = connect(addr, &server_fp, Some((vec![known_cert], known_key)))
        .await
        .expect("registered client handshake");
    let mut device = String::new();
    let mut known = known;
    known.read_to_string(&mut device).await.unwrap();
    let expected = DeviceId::from_fingerprint(&known_fp).to_string();
    eprintln!("registered client device_id = {device}");
    assert_eq!(device, expected);
    assert_eq!(accepted.load(Ordering::SeqCst), 1);

    let (rejected, data) = read_after_connect(
        connect(addr, &server_fp, Some((vec![unknown_cert], unknown_key))).await,
    )
    .await;
    assert!(rejected, "unknown client certificate was accepted");
    assert!(data.is_none());

    let (rejected, data) = read_after_connect(connect(addr, &server_fp, None).await).await;
    assert!(rejected, "client without a certificate was accepted");
    assert!(data.is_none());

    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        accepted.load(Ordering::SeqCst),
        1,
        "handler ran for a rejected client"
    );

    server.abort();
    let _ = server.await;
}

#[test]
fn fingerprint_vectors_match_spec() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../protocol/vectors/fingerprint.json"
    );
    let Ok(text) = std::fs::read_to_string(path) else {
        eprintln!("skipping fingerprint vectors: {path} not found");
        return;
    };
    let document: serde_json::Value = serde_json::from_str(&text).unwrap();
    let cases = document["cases"].as_array().expect("cases array");
    assert!(!cases.is_empty());
    for case in cases {
        let spki = base64::engine::general_purpose::STANDARD
            .decode(case["spki_der_b64"].as_str().unwrap())
            .unwrap();
        let fingerprint = Fingerprint::from_spki(&spki);
        assert_eq!(
            fingerprint.to_hex(),
            case["spki_der_sha256_hex"].as_str().unwrap()
        );
        assert_eq!(fingerprint.to_base64url(), case["fp"].as_str().unwrap());
        assert_eq!(
            fingerprint.device_id().as_str(),
            case["agent_id"].as_str().unwrap()
        );
    }
}

#[derive(Debug, Default)]
struct MutableRegistry {
    trusted: RwLock<HashSet<Fingerprint>>,
}

impl MutableRegistry {
    fn insert(&self, fingerprint: Fingerprint) {
        self.trusted.write().unwrap().insert(fingerprint);
    }

    fn remove(&self, fingerprint: &Fingerprint) {
        self.trusted.write().unwrap().remove(fingerprint);
    }
}

impl TrustedDevices for MutableRegistry {
    fn is_trusted(&self, fingerprint: &Fingerprint) -> bool {
        self.trusted.read().unwrap().contains(fingerprint)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revocation_is_visible_to_live_connection_recheck() {
    let (server_cert, server_key, server_fp) = make_cert("localhost");
    let (client_cert, client_key, client_fp) = make_cert("known-phone");
    let registry = Arc::new(MutableRegistry::default());
    registry.insert(client_fp);

    let config = server_config(
        vec![server_cert],
        server_key,
        registry.clone() as Arc<dyn TrustedDevices>,
    )
    .unwrap();
    let acceptor = TlsAcceptor::from(config);
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn({
        let acceptor = acceptor.clone();
        let registry = Arc::clone(&registry);
        async move {
            let (tcp, _) = listener.accept().await.unwrap();
            accept_connection(&acceptor, tcp, registry.as_ref()).await
        }
    });

    let client = connect(addr, &server_fp, Some((vec![client_cert], client_key)))
        .await
        .expect("registered client");
    let connection = server.await.unwrap().expect("server handshake");
    assert!(connection.recheck(registry.as_ref()));

    registry.remove(&client_fp);
    assert!(
        !connection.recheck(registry.as_ref()),
        "revoked device still passed per-request recheck"
    );

    drop(client);
    drop(connection);
}
