//! UDP beacon and mDNS advertisement.

use std::io;
use std::net::{Ipv4Addr, UdpSocket};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ipnet::IpNet;
use mdns_sd::{ServiceDaemon, ServiceInfo};
use tokio::net::UdpSocket as TokioUdpSocket;

pub const BEACON_PORT: u16 = 47821;

pub fn beacon_payload(agent_id: &str, port: u16, ts: i64) -> String {
    format!("{{\"p\":\"palmpc\",\"v\":1,\"id\":\"{agent_id}\",\"port\":{port},\"ts\":{ts}}}")
}

pub fn allowed_ip(ip: Ipv4Addr, networks: &[String]) -> bool {
    if networks.is_empty() {
        return true;
    }
    networks.iter().any(|network| {
        network
            .parse::<IpNet>()
            .map(|network| network.contains(&std::net::IpAddr::V4(ip)))
            .unwrap_or(false)
    })
}

pub fn default_gateway() -> Option<Ipv4Addr> {
    let text = std::fs::read_to_string("/proc/net/route").ok()?;
    for line in text.lines().skip(1) {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 3 || fields[1] != "00000000" {
            continue;
        }
        let value = u32::from_str_radix(fields[2], 16).ok()?;
        let address = Ipv4Addr::from(value.to_le_bytes());
        if !address.is_unspecified() {
            return Some(address);
        }
    }
    None
}

pub fn local_ipv4_for(gateway: Ipv4Addr) -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect((gateway, BEACON_PORT)).ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) => Some(ip),
        _ => None,
    }
}

pub async fn run(networks: Vec<String>, agent_id: String, port: u16) -> io::Result<()> {
    let mdns = ServiceDaemon::new().map_err(io::Error::other)?;
    let host = std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "palmPC".to_owned());
    let beacon = TokioUdpSocket::bind(("0.0.0.0", 0)).await?;
    let mut registered: Option<(String, Ipv4Addr)> = None;
    loop {
        let gateway = default_gateway();
        let local = gateway.and_then(local_ipv4_for);
        let advertise = local.map(|ip| allowed_ip(ip, &networks)).unwrap_or(false);
        if advertise {
            let ip = local.expect("advertise requires local ip");
            if registered.as_ref().map(|(_, old)| *old) != Some(ip) {
                if let Some((name, _)) = registered.take() {
                    let _ = mdns.unregister(&name);
                }
                let instance = format!("{host}-{agent_id}");
                let properties = [("v", "1"), ("id", agent_id.as_str())];
                let service = ServiceInfo::new(
                    "_palmpc._tcp.local.",
                    &instance,
                    &format!("{host}.local."),
                    std::net::IpAddr::V4(ip),
                    port,
                    properties.as_slice(),
                )
                .map_err(io::Error::other)?;
                let fullname = service.get_fullname().to_owned();
                mdns.register(service).map_err(io::Error::other)?;
                registered = Some((fullname, ip));
            }
            if let Some(gateway) = gateway {
                let payload = beacon_payload(&agent_id, port, now_secs());
                let _ = beacon
                    .send_to(payload.as_bytes(), (gateway, BEACON_PORT))
                    .await;
            }
        } else if let Some((name, _)) = registered.take() {
            let _ = mdns.unregister(&name);
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beacon_vectors_match() {
        let vector: serde_json::Value =
            serde_json::from_str(include_str!("../../../../protocol/vectors/beacon.json")).unwrap();
        for case in vector["cases"].as_array().unwrap() {
            let fields = &case["fields"];
            let payload = beacon_payload(
                fields["id"].as_str().unwrap(),
                fields["port"].as_u64().unwrap() as u16,
                fields["ts"].as_i64().unwrap(),
            );
            assert_eq!(payload, case["beacon_json"].as_str().unwrap());
            assert!(payload.len() <= 256);
        }
    }

    #[test]
    fn allowed_networks() {
        let networks = vec!["192.168.1.0/24".to_owned()];
        assert!(allowed_ip("192.168.1.9".parse().unwrap(), &networks));
        assert!(!allowed_ip("10.0.0.1".parse().unwrap(), &networks));
        assert!(allowed_ip("10.0.0.1".parse().unwrap(), &[]));
    }
}
