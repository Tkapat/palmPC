//! Pairing proof, SAS and certificate checks.

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use x509_parser::parse_x509_certificate;

use crate::tls::{DeviceId, Fingerprint};

pub const PROOF_PREFIX: &[u8] = b"palmpc-pair-v1";
pub const SAS_PREFIX: &[u8] = b"palmpc-sas-v1";
const EC_PUBLIC_KEY_OID: &str = "1.2.840.10045.2.1";
const PRIME256V1_OID: &str = "1.2.840.10045.3.1.7";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairingError {
    BadCertificate(String),
    BadProof,
    BadRequest(String),
}

impl std::fmt::Display for PairingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PairingError::BadCertificate(message) => write!(f, "bad certificate: {message}"),
            PairingError::BadProof => f.write_str("bad proof"),
            PairingError::BadRequest(message) => write!(f, "bad request: {message}"),
        }
    }
}

impl std::error::Error for PairingError {}

pub fn proof(sec: &[u8; 32], nonce: &[u8; 32], cert_der: &[u8]) -> [u8; 32] {
    let cert_hash = Sha256::digest(cert_der);
    let mut mac = Hmac::<Sha256>::new_from_slice(sec).expect("HMAC accepts 32-byte key");
    mac.update(PROOF_PREFIX);
    mac.update(nonce);
    mac.update(&cert_hash);
    mac.finalize().into_bytes().into()
}

pub fn verify_proof(
    sec: &[u8; 32],
    nonce: &[u8; 32],
    cert_der: &[u8],
    received: &[u8; 32],
) -> bool {
    let cert_hash = Sha256::digest(cert_der);
    let mut mac = Hmac::<Sha256>::new_from_slice(sec).expect("HMAC accepts 32-byte key");
    mac.update(PROOF_PREFIX);
    mac.update(nonce);
    mac.update(&cert_hash);
    mac.verify_slice(received).is_ok()
}

pub fn sas_code(server_fp: &Fingerprint, device_id: &DeviceId, nonce: &[u8; 32]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(SAS_PREFIX);
    hasher.update(server_fp.to_base64url().as_bytes());
    hasher.update(device_id.as_str().as_bytes());
    hasher.update(nonce);
    let digest = hasher.finalize();
    let mut value = 0u32;
    for byte in digest {
        value = (value * 256 + u32::from(byte)) % 1_000_000;
    }
    format!("{value:06}")
}

pub fn validate_certificate(cert_der: &[u8]) -> Result<Fingerprint, PairingError> {
    if cert_der.is_empty() || cert_der.len() > 4096 {
        return Err(PairingError::BadCertificate(
            "invalid certificate size".into(),
        ));
    }
    let (rest, cert) = parse_x509_certificate(cert_der)
        .map_err(|err| PairingError::BadCertificate(err.to_string()))?;
    if !rest.is_empty() {
        return Err(PairingError::BadCertificate(
            "trailing certificate data".into(),
        ));
    }
    let algorithm = cert.public_key().algorithm.algorithm.to_id_string();
    if algorithm != EC_PUBLIC_KEY_OID {
        return Err(PairingError::BadCertificate(
            "certificate key is not EC".into(),
        ));
    }
    let parameters = cert
        .public_key()
        .algorithm
        .parameters
        .as_ref()
        .and_then(|parameters| parameters.as_oid().ok())
        .map(|oid| oid.to_id_string());
    if parameters.as_deref() != Some(PRIME256V1_OID) {
        return Err(PairingError::BadCertificate(
            "certificate key is not P-256".into(),
        ));
    }
    Fingerprint::from_cert_der(&rustls::pki_types::CertificateDer::from(cert_der.to_vec()))
        .map_err(|err| PairingError::BadCertificate(err.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn proof_and_sas_vectors() {
        let vector: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../protocol/vectors/pairing_hmac.json"
        ))
        .unwrap();
        for case in vector["cases"].as_array().unwrap() {
            let sec: [u8; 32] = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(case["sec_b64url"].as_str().unwrap())
                .unwrap()
                .try_into()
                .unwrap();
            let nonce: [u8; 32] = base64::engine::general_purpose::STANDARD
                .decode(case["nonce_b64"].as_str().unwrap())
                .unwrap()
                .try_into()
                .unwrap();
            let cert = base64::engine::general_purpose::STANDARD
                .decode(case["cert_der_b64"].as_str().unwrap())
                .unwrap();
            let expected = base64::engine::general_purpose::STANDARD
                .decode(case["proof_b64"].as_str().unwrap())
                .unwrap();
            assert_eq!(proof(&sec, &nonce, &cert).to_vec(), expected);
        }

        let vector: serde_json::Value =
            serde_json::from_str(include_str!("../../../../protocol/vectors/sas.json")).unwrap();
        for case in vector["cases"].as_array().unwrap() {
            let fp_bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(case["server_fp"].as_str().unwrap())
                .unwrap();
            let fp = Fingerprint::from_bytes(fp_bytes.try_into().unwrap());
            let device_id =
                crate::tls::DeviceId::from_hex(case["device_id"].as_str().unwrap()).unwrap();
            let nonce: [u8; 32] = base64::engine::general_purpose::STANDARD
                .decode(case["nonce_b64"].as_str().unwrap())
                .unwrap()
                .try_into()
                .unwrap();
            assert_eq!(
                sas_code(&fp, &device_id, &nonce),
                case["code"].as_str().unwrap()
            );
        }
    }

    #[test]
    fn validates_ec_p256_vector_cert() {
        let vector: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../protocol/vectors/pairing_hmac.json"
        ))
        .unwrap();
        let cert = base64::engine::general_purpose::STANDARD
            .decode(vector["cases"][0]["cert_der_b64"].as_str().unwrap())
            .unwrap();
        let fingerprint = validate_certificate(&cert).unwrap();
        assert_eq!(fingerprint.to_base64url().len(), 43);
    }
}
