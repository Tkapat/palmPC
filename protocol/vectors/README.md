# palmPC test vectors (spec v0.8)

These files are normative for spec v0.8 (introduced in v0.5, values unchanged). Implementations MUST reproduce the
expected values byte-for-byte. All keys/certs below are public test material and
MUST NOT be used outside tests.

| File | Covers | Spec section |
|---|---|---|
| `fingerprint.json` | `fp` and `agent_id` from an ECDSA P-256 SPKI DER | 3.1 |
| `pairing_hmac.json` | pairing `proof` | 5.3 |
| `sas.json` | 6-digit SAS code | 5.4 |
| `beacon.json` | canonical UDP beacon bytes | 6.1 |
| `paths.json` | relative-path accept/reject cases | 7 |

## Encoding rules (must match SPEC.md §2)

- **base64url** = RFC 4648 §5, URL alphabet, **no `=` padding**. Used for `fp`,
  QR `sec`, ETags and cursors.
- **base64** = RFC 4648 §4, standard alphabet, **with `=` padding**. Used for all
  JSON fields whose name ends in `_b64` (`cert_der_b64`, `nonce_b64`,
  `proof_b64`).
- **hex** = lowercase, no prefix.
- Integers are big-endian unless a field explicitly says otherwise.

Each JSON case carries both encoded and `*_hex` forms where ambiguity is
possible, so a reader never has to guess.

## Verifying

```
python3 vectors/verify.py
```

`verify.py` is stdlib-only and recomputes every value from the recorded inputs.

## Notes per file

- `fingerprint.json`: `spki_der_b64` is the **SubjectPublicKeyInfo** DER, not the
  certificate DER. `spki_der_sha256_hex` is the raw 32-byte digest.
  `fp = base64url(digest)`, `agent_id = first 16 hex chars of digest`.
- `pairing_hmac.json`: the HMAC message is
  `ASCII("palmpc-pair-v1") || nonce || SHA-256(cert_der)`; `hmac_message_hex`
  is the full concatenated message. `proof_b64` is standard base64.
- `sas.json`: the SAS message is
  `ASCII("palmpc-sas-v1") || ASCII(server_fp) || ASCII(device_id) || nonce`.
  `decimal6` = interpret the full 32-byte SHA-256 digest as a big-endian
  unsigned integer, take it modulo 1,000,000, then format as 6 digits with
  leading zeros. `code_display` groups it as `NNN NNN`.
- `beacon.json`: UTF-8, no whitespace, keys in the order `p,v,id,port,ts`,
  decimal integers, no trailing newline, total length ≤ 256 bytes.
