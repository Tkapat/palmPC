use std::collections::HashMap;
use std::sync::Arc;

use palmpc_api::identity::Identity;
use palmpc_api::registry::DeviceRegistry;
use palmpc_api::routes::AppState;
use palmpc_api::server;
use palmpc_api::tls::{server_config, Fingerprint, PinnedServerVerifier};
use palmpc_core::confined::Root;
use palmpc_core::jobs::JobManager;
use palmpc_core::roots::RootHandle;
use palmpc_core::upload::UploadManager;
use rcgen::{generate_simple_self_signed, CertifiedKey};
use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer, ServerName};
use rustls::ClientConfig;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsConnector;

fn make_client() -> (
    Vec<rustls::pki_types::CertificateDer<'static>>,
    PrivateKeyDer<'static>,
    Fingerprint,
) {
    let CertifiedKey { cert, key_pair } =
        generate_simple_self_signed(vec!["phone".into()]).unwrap();
    let cert = cert.der().clone();
    let key: PrivateKeyDer<'static> = PrivatePkcs8KeyDer::from(key_pair.serialize_der()).into();
    let fp = Fingerprint::from_cert_der(&cert).unwrap();
    (vec![cert], key, fp)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mtls_http_info_endpoint_works() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("root")).unwrap();
    let root = Root::open_path(dir.path().join("root")).unwrap();
    let mut roots = HashMap::new();
    roots.insert("home".to_owned(), RootHandle::named(root, "Home", true));
    let state_dir = dir.path().join("state");
    let identity = Identity::load_or_create(&state_dir, "localhost").unwrap();
    let registry = Arc::new(DeviceRegistry::load(state_dir.join("devices.json")).unwrap());
    let (client_cert, client_key, client_fp) = make_client();
    registry.add(&client_fp, "phone", 1).unwrap();

    let uploads = Arc::new(UploadManager::new(state_dir.join("uploads"), roots.clone()).unwrap());
    let jobs = Arc::new(JobManager::new(roots.clone()));
    let app_state = AppState {
        agent_id: identity.fingerprint.device_id().as_str().to_owned(),
        agent_name: "test".into(),
        roots,
        root_order: vec!["home".to_owned()],
        uploads,
        jobs,
        registry: registry.clone(),
        audit: None,
    };
    let tls = server_config(identity.cert_chain, identity.key, registry.clone()).unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_fp = identity.fingerprint;
    let registry_for_server = registry.clone();
    let handle = tokio::spawn(async move {
        let _ = server::serve(listener, tls, registry_for_server, app_state).await;
    });

    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let algs = provider.signature_verification_algorithms;
    let verifier = Arc::new(PinnedServerVerifier::new(server_fp, algs));
    let config = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(client_cert, client_key)
        .unwrap();
    let tcp = TcpStream::connect(addr).await.unwrap();
    let connector = TlsConnector::from(Arc::new(config));
    let name = ServerName::try_from("localhost").unwrap();
    let mut stream = connector.connect(name, tcp).await.unwrap();
    stream
        .write_all(b"GET /v1/info HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).await.unwrap();
    let text = String::from_utf8_lossy(&response);
    assert!(text.starts_with("HTTP/1.1 200"), "{text}");
    assert!(text.contains("\"agent_name\":\"test\""), "{text}");
    handle.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_live_connection_is_dropped_without_http_response() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("root")).unwrap();
    let root = Root::open_path(dir.path().join("root")).unwrap();
    let mut roots = HashMap::new();
    roots.insert("home".to_owned(), RootHandle::named(root, "Home", true));
    let state_dir = dir.path().join("state");
    let identity = Identity::load_or_create(&state_dir, "localhost").unwrap();
    let registry = Arc::new(DeviceRegistry::load(state_dir.join("devices.json")).unwrap());
    let (client_cert, client_key, client_fp) = make_client();
    registry.add(&client_fp, "phone", 1).unwrap();

    let uploads = Arc::new(UploadManager::new(state_dir.join("uploads"), roots.clone()).unwrap());
    let jobs = Arc::new(JobManager::new(roots.clone()));
    let app_state = AppState {
        agent_id: identity.fingerprint.device_id().as_str().to_owned(),
        agent_name: "test".into(),
        roots,
        root_order: vec!["home".to_owned()],
        uploads,
        jobs,
        registry: registry.clone(),
        audit: None,
    };
    let tls = server_config(identity.cert_chain, identity.key, registry.clone()).unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_fp = identity.fingerprint;
    let registry_for_server = registry.clone();
    let handle = tokio::spawn(async move {
        let _ = server::serve(listener, tls, registry_for_server, app_state).await;
    });

    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let algs = provider.signature_verification_algorithms;
    let verifier = Arc::new(PinnedServerVerifier::new(server_fp, algs));
    let config = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(client_cert, client_key)
        .unwrap();
    let tcp = TcpStream::connect(addr).await.unwrap();
    let connector = TlsConnector::from(Arc::new(config));
    let name = ServerName::try_from("localhost").unwrap();
    let mut stream = connector.connect(name, tcp).await.unwrap();

    // Revoke after the handshake: the live connection must be dropped on the
    // next request, never answered with an invented 401/`unauthorized` code.
    assert!(registry.revoke_self(&client_fp).unwrap());
    let _ = stream
        .write_all(b"GET /v1/info HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .await;
    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response).await;
    let text = String::from_utf8_lossy(&response);
    assert!(!text.contains("agent_name"), "{text}");
    assert!(!text.contains("unauthorized"), "{text}");
    assert!(!text.contains(" 200 "), "{text}");
    handle.abort();
}
