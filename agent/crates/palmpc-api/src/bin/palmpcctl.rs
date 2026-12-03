use std::io::{BufReader, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use palmpc_api::identity::Identity;
use palmpc_api::pairing;
use palmpc_api::registry::DeviceRegistry;
use palmpc_api::tls::{pairing_server_config, Fingerprint, HandshakeLimiter, PinnedServerVerifier};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::ClientConfig;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;
use tokio_rustls::{TlsAcceptor, TlsConnector};

struct Args {
    url: String,
    fp: String,
    cert: PathBuf,
    key: PathBuf,
    command: String,
}

fn usage() -> ! {
    eprintln!(
        "usage: palmpcctl [--url https://HOST:PORT] [--fp FP] [--cert PATH] [--key PATH] info|health|roots"
    );
    std::process::exit(2);
}

fn parse_args() -> Args {
    let mut url = std::env::var("PALMPC_URL").unwrap_or_else(|_| "https://127.0.0.1:47820".into());
    let mut fp = std::env::var("PALMPC_FP").unwrap_or_default();
    let mut cert = std::env::var_os("PALMPC_CERT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("client.crt"));
    let mut key = std::env::var_os("PALMPC_KEY")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("client.key"));
    let mut command = "info".to_owned();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--url" => url = args.next().unwrap_or_else(|| usage()),
            "--fp" => fp = args.next().unwrap_or_else(|| usage()),
            "--cert" => cert = PathBuf::from(args.next().unwrap_or_else(|| usage())),
            "--key" => key = PathBuf::from(args.next().unwrap_or_else(|| usage())),
            "--help" | "-h" => usage(),
            other => command = other.to_owned(),
        }
    }
    Args {
        url,
        fp,
        cert,
        key,
        command,
    }
}

fn load_client_identity(
    cert_path: &PathBuf,
    key_path: &PathBuf,
) -> Result<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>), Box<dyn std::error::Error>> {
    let cert_bytes = std::fs::read(cert_path)?;
    let certs: Vec<CertificateDer<'static>> =
        rustls_pemfile::certs(&mut BufReader::new(cert_bytes.as_slice()))
            .collect::<Result<_, _>>()?;
    let key_bytes = std::fs::read(key_path)?;
    let key = rustls_pemfile::private_key(&mut BufReader::new(key_bytes.as_slice()))?
        .ok_or("missing client private key")?;
    Ok((certs, key))
}

fn parse_fp(value: &str) -> Result<Fingerprint, Box<dyn std::error::Error>> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(value)?;
    let bytes: [u8; 32] = bytes
        .try_into()
        .map_err(|_| "fingerprint must decode to 32 bytes")?;
    Ok(Fingerprint::from_bytes(bytes))
}

fn split_url(url: &str) -> Result<(String, u16, String), Box<dyn std::error::Error>> {
    let rest = url
        .strip_prefix("https://")
        .ok_or("url must start with https://")?;
    let (authority, path) = match rest.split_once('/') {
        Some((authority, path)) => (authority, format!("/{path}")),
        None => (rest, "/v1/info".to_owned()),
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host.to_owned(), port.parse::<u16>()?),
        None => (authority.to_owned(), 47820),
    };
    Ok((host, port, path))
}

#[tokio::main]
async fn main() -> ExitCode {
    if std::env::args().skip(1).any(|arg| arg == "pair") {
        return match run_pair().await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("palmpcctl: {err}");
                ExitCode::FAILURE
            }
        };
    }
    if std::env::args()
        .skip(1)
        .any(|arg| arg == "--version" || arg == "-V")
    {
        println!("palmpcctl {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("palmpcctl: {err}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let args = parse_args();
    let path = match args.command.as_str() {
        "info" => "/v1/info",
        "health" => "/v1/health",
        "roots" => "/v1/roots",
        other => {
            eprintln!("palmpcctl: unknown command: {other}");
            usage();
        }
    };
    let (host, port, _) = split_url(&args.url)?;
    let server_fp = parse_fp(&args.fp)?;
    let (certs, key) = load_client_identity(&args.cert, &args.key)?;
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let algs = provider.signature_verification_algorithms;
    let verifier = Arc::new(PinnedServerVerifier::new(server_fp, algs));
    let config = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(certs, key)?;
    let tcp = TcpStream::connect((host.as_str(), port)).await?;
    let connector = TlsConnector::from(Arc::new(config));
    let name = ServerName::try_from(host.as_str())?.to_owned();
    let mut stream = connector.connect(name, tcp).await?;
    let request =
        format!("GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await?;
    let mut response = Vec::new();
    stream.read_to_end(&mut response).await?;
    let text = String::from_utf8_lossy(&response);
    let (headers, body) = text
        .split_once("\r\n\r\n")
        .ok_or("malformed HTTP response")?;
    if !headers.starts_with("HTTP/1.1 2") && !headers.starts_with("HTTP/1.0 2") {
        return Err(format!("server returned:\n{text}").into());
    }
    std::io::stdout().write_all(body.as_bytes())?;
    if !body.ends_with('\n') {
        println!();
    }
    Ok(())
}

fn state_dir() -> PathBuf {
    std::env::var_os("PALMPC_STATE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."))
                .join(".local/share/palmpc")
        })
}

fn hostname() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "palmPC".to_owned())
}

fn local_ipv4() -> String {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok();
    if let Some(socket) = socket {
        if socket.connect("192.0.2.1:9").is_ok() {
            if let Ok(addr) = socket.local_addr() {
                return addr.ip().to_string();
            }
        }
    }
    "127.0.0.1".to_owned()
}

async fn run_pair() -> Result<(), Box<dyn std::error::Error>> {
    let mut listen = "0.0.0.0:47822".to_owned();
    let mut window = 120u64;
    let mut state = state_dir();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "pair" => {}
            "--listen" => listen = args.next().ok_or("--listen requires a value")?,
            "--window" => window = args.next().ok_or("--window requires a value")?.parse()?,
            "--state-dir" => {
                state = PathBuf::from(args.next().ok_or("--state-dir requires a value")?)
            }
            other => return Err(format!("unknown pair argument: {other}").into()),
        }
    }
    let identity = Identity::load_or_create(&state, "palmpcd")?;
    let registry = DeviceRegistry::load(state.join("devices.json"))?;
    let agent_name = hostname();
    let server_fp = identity.fingerprint;
    let sec: [u8; 32] = rand::random();
    let start = now_secs();
    let exp = start + window as i64;
    let ip = local_ipv4();
    let listener = TcpListener::bind(&listen).await?;
    let pairing_port = listener.local_addr()?.port();
    let uri = format!(
        "palmpc://pair?v=1&ip={ip}&port={pairing_port}&fp={}&sec={}&name={}&exp={exp}",
        server_fp.to_base64url(),
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sec),
        percent_encoding::utf8_percent_encode(&agent_name, percent_encoding::NON_ALPHANUMERIC),
    );
    let qr = qrcode::QrCode::new(uri.as_bytes())?;
    let rendered = qr
        .render::<qrcode::render::unicode::Dense1x2>()
        .quiet_zone(true)
        .build();
    println!("{rendered}");
    println!("{uri}");
    println!("Pairing window open for {window}s. Ctrl-C to cancel.");

    let tls = pairing_server_config(identity.cert_chain, identity.key)?;
    let acceptor = TlsAcceptor::from(tls);
    let handshakes = HandshakeLimiter::new();
    let mut failures = 0u32;
    while now_secs() < exp && failures < 3 {
        let remaining = (exp - now_secs()).max(1) as u64;
        let (tcp, peer) = match timeout(Duration::from_secs(remaining), listener.accept()).await {
            Ok(Ok(accepted)) => accepted,
            Ok(Err(err)) => return Err(err.into()),
            Err(_) => break,
        };
        let ip = peer.ip();
        if !handshakes.allowed(ip) {
            drop(tcp);
            continue;
        }
        let mut stream = match timeout(Duration::from_secs(10), acceptor.accept(tcp)).await {
            Ok(Ok(stream)) => stream,
            Ok(Err(err)) => {
                handshakes.record_failure(ip);
                eprintln!("pairing TLS error: {err}");
                continue;
            }
            Err(_) => {
                handshakes.record_failure(ip);
                continue;
            }
        };
        let (request, body) = match read_http(&mut stream).await {
            Ok(value) => value,
            Err(err) => {
                respond(&mut stream, "400 Bad Request", &serde_json::json!({"error": {"code": "invalid_request", "message": err.to_string(), "request_id": "pair"}})).await?;
                continue;
            }
        };
        if !request.starts_with("POST /v1/pair ") {
            respond(&mut stream, "404 Not Found", &serde_json::json!({"error": {"code": "not_found", "message": "not found", "request_id": "pair"}})).await?;
            continue;
        }
        let parsed: PairRequest = match serde_json::from_slice(&body) {
            Ok(parsed) => parsed,
            Err(err) => {
                respond(&mut stream, "400 Bad Request", &serde_json::json!({"error": {"code": "invalid_request", "message": err.to_string(), "request_id": "pair"}})).await?;
                continue;
            }
        };
        if now_secs() >= exp {
            respond(&mut stream, "410 Gone", &serde_json::json!({"error": {"code": "pairing_expired", "message": "pairing window expired", "request_id": "pair"}})).await?;
            break;
        }
        if parsed.device_name.is_empty() || parsed.device_name.len() > 64 {
            respond(&mut stream, "400 Bad Request", &serde_json::json!({"error": {"code": "invalid_request", "message": "invalid device_name", "request_id": "pair"}})).await?;
            continue;
        }
        let cert_der = match base64::engine::general_purpose::STANDARD.decode(&parsed.cert_der_b64)
        {
            Ok(value) => value,
            Err(_) => {
                failures += 1;
                respond_pair_error(&mut stream, "pairing_bad_cert", failures).await?;
                continue;
            }
        };
        let nonce = match base64::engine::general_purpose::STANDARD.decode(&parsed.nonce_b64) {
            Ok(value) if value.len() == 32 => value,
            _ => {
                failures += 1;
                respond_pair_error(&mut stream, "pairing_bad_cert", failures).await?;
                continue;
            }
        };
        let received = match base64::engine::general_purpose::STANDARD.decode(&parsed.proof_b64) {
            Ok(value) if value.len() == 32 => value,
            _ => {
                failures += 1;
                respond_pair_error(&mut stream, "pairing_bad_proof", failures).await?;
                continue;
            }
        };
        let fingerprint = match pairing::validate_certificate(&cert_der) {
            Ok(fingerprint) => fingerprint,
            Err(err) => {
                failures += 1;
                let _ = err;
                respond_pair_error(&mut stream, "pairing_bad_cert", failures).await?;
                continue;
            }
        };
        let nonce: [u8; 32] = nonce.try_into().expect("checked length");
        let received: [u8; 32] = received.try_into().expect("checked length");
        if !pairing::verify_proof(&sec, &nonce, &cert_der, &received) {
            failures += 1;
            respond_pair_error(&mut stream, "pairing_bad_proof", failures).await?;
            continue;
        }
        let device_id = fingerprint.device_id();
        let code = pairing::sas_code(&server_fp, &device_id, &nonce);
        println!(
            "Pair \"{}\"? code {} {} [y/N]",
            parsed.device_name,
            &code[..3],
            &code[3..]
        );
        let mut answer = String::new();
        std::io::stdin().read_line(&mut answer)?;
        if answer.trim().eq_ignore_ascii_case("y") || answer.trim().eq_ignore_ascii_case("yes") {
            registry.add(&fingerprint, &parsed.device_name, now_millis())?;
            let body = serde_json::json!({
                "agent_id": server_fp.device_id().as_str(),
                "agent_name": agent_name,
                "proto": "1",
            });
            respond(&mut stream, "200 OK", &body).await?;
            println!("Paired \"{}\" ({}).", parsed.device_name, device_id);
            return Ok(());
        }
        respond(&mut stream, "403 Forbidden", &serde_json::json!({"error": {"code": "pairing_rejected", "message": "pairing rejected", "request_id": "pair"}})).await?;
        return Ok(());
    }
    if failures >= 3 {
        println!("Pairing window closed after 3 failed proofs.");
    } else {
        println!("Pairing window expired.");
    }
    Ok(())
}

async fn respond_pair_error(
    stream: &mut tokio_rustls::server::TlsStream<TcpStream>,
    code: &str,
    failures: u32,
) -> Result<(), Box<dyn std::error::Error>> {
    let _ = failures;
    let body = serde_json::json!({"error": {"code": code, "message": "pairing failed", "request_id": "pair"}});
    respond(stream, "403 Forbidden", &body).await
}

async fn respond(
    stream: &mut tokio_rustls::server::TlsStream<TcpStream>,
    status: &str,
    body: &serde_json::Value,
) -> Result<(), Box<dyn std::error::Error>> {
    let text = body.to_string();
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await?;
    Ok(())
}

async fn read_http(
    stream: &mut tokio_rustls::server::TlsStream<TcpStream>,
) -> Result<(String, Vec<u8>), Box<dyn std::error::Error>> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Err("connection closed before headers".into());
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.len() > 32 * 1024 {
            return Err("request too large".into());
        }
        if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break position + 4;
        }
    };
    let headers = String::from_utf8_lossy(&buffer[..header_end]).into_owned();
    let first_line = headers.lines().next().unwrap_or("").to_owned();
    let length = headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.eq_ignore_ascii_case("content-length") {
                value.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .unwrap_or(0);
    if length > 16 * 1024 {
        return Err("request body too large".into());
    }
    while buffer.len() < header_end + length {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Err("connection closed before body".into());
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    Ok((first_line, buffer[header_end..header_end + length].to_vec()))
}

#[derive(serde::Deserialize)]
struct PairRequest {
    device_name: String,
    cert_der_b64: String,
    nonce_b64: String,
    proof_b64: String,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
