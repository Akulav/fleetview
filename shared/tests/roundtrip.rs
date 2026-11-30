use fleetview_shared::crypto::{cert_fingerprint, secrets_match, MasterIdentity};
use fleetview_shared::discovery::DiscoveryBeacon;
use fleetview_shared::protocol::{AgentMsg, MasterMsg};
use fleetview_shared::PROTOCOL_VERSION;

#[test]
fn identity_sign_and_verify() {
    let id = MasterIdentity::generate();
    let pk = id.public_key_b64().unwrap();
    let msg = b"hello fleet";
    let sig = id.sign(msg).unwrap();
    assert!(fleetview_shared::crypto::verify_signature(&pk, msg, &sig));
    assert!(!fleetview_shared::crypto::verify_signature(
        &pk,
        b"tampered",
        &sig
    ));
}

#[test]
fn beacon_signature_roundtrip() {
    let id = MasterIdentity::generate();
    let bytes = DiscoveryBeacon::signing_bytes(PROTOCOL_VERSION, 48620, "abcd", "Master", 123);
    let sig = id.sign(&bytes).unwrap();
    let beacon = DiscoveryBeacon {
        protocol: PROTOCOL_VERSION,
        control_port: 48620,
        cert_fingerprint: "abcd".into(),
        master_name: "Master".into(),
        issued_at_ms: 123,
        signature: sig,
    };
    let pk = id.public_key_b64().unwrap();
    assert!(fleetview_shared::crypto::verify_signature(
        &pk,
        &beacon.canonical_bytes(),
        &beacon.signature
    ));
}

#[test]
fn fingerprint_is_stable_hex() {
    let fp = cert_fingerprint(b"some-der-bytes");
    assert_eq!(fp.len(), 64);
    assert!(fp.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(secrets_match(&fp, &cert_fingerprint(b"some-der-bytes")));
}

#[test]
fn hello_without_agent_key_still_parses() {
    // What an agent older than 0.5.0 sends: no `agent_key` field.
    #[derive(serde::Serialize)]
    struct OldHello {
        protocol: u32,
        agent_id: String,
        hostname: String,
        agent_version: String,
        enrollment_secret: String,
    }
    #[derive(serde::Serialize)]
    enum OldAgentMsg {
        Hello(OldHello),
    }
    let old = OldAgentMsg::Hello(OldHello {
        protocol: PROTOCOL_VERSION,
        agent_id: "ab12".into(),
        hostname: "PC".into(),
        agent_version: "0.4.1".into(),
        enrollment_secret: "s".into(),
    });
    let bytes = rmp_serde::to_vec_named(&old).unwrap();
    match rmp_serde::from_slice::<AgentMsg>(&bytes).unwrap() {
        AgentMsg::Hello(h) => {
            assert_eq!(h.agent_id, "ab12");
            assert!(h.agent_key.is_empty());
        }
        _ => panic!("wrong variant"),
    }
}

#[test]
fn agent_key_hash_is_stable() {
    let h = fleetview_shared::crypto::agent_key_hash("k1");
    assert_eq!(h.len(), 64);
    assert_eq!(h, fleetview_shared::crypto::agent_key_hash(" k1 "));
    assert_ne!(h, fleetview_shared::crypto::agent_key_hash("k2"));
}

#[test]
fn protocol_messagepack_roundtrip() {
    let msg = MasterMsg::FileChunk {
        transfer_id: "t1".into(),
        data: vec![0u8, 1, 2, 3, 255],
    };
    let bytes = rmp_serde::to_vec_named(&msg).unwrap();
    let back: MasterMsg = rmp_serde::from_slice(&bytes).unwrap();
    match back {
        MasterMsg::FileChunk { transfer_id, data } => {
            assert_eq!(transfer_id, "t1");
            assert_eq!(data, vec![0u8, 1, 2, 3, 255]);
        }
        _ => panic!("wrong variant"),
    }

    let frame = AgentMsg::ScreenFrame {
        command_id: Some("c".into()),
        width: 4,
        height: 2,
        jpeg: vec![9, 8, 7],
    };
    let bytes = rmp_serde::to_vec_named(&frame).unwrap();
    let _back: AgentMsg = rmp_serde::from_slice(&bytes).unwrap();
}

fn sample_telemetry() -> fleetview_shared::protocol::Telemetry {
    use fleetview_shared::protocol::{DiskInfo, GpuInfo, Telemetry};
    Telemetry {
        hostname: "PC-001".into(),
        os_version: "Windows 11 Pro 24H2 (26100)".into(),
        logged_in_user: Some("ana".into()),
        uptime_secs: 3600,
        cpu_usage_pct: 4.5,
        cpu_name: "Intel(R) Core(TM) i5-12400".into(),
        cpu_cores: 12,
        mem_total_mb: 16_000,
        mem_used_mb: 7_900,
        disks: vec![DiskInfo {
            mount: "C:\\".into(),
            total_gb: 512.0,
            available_gb: 210.4,
        }],
        ip_addresses: vec!["192.168.1.20".into(), "fe80::1".into()],
        mac_addresses: vec!["AA:BB:CC:DD:EE:FF".into()],
        agent_version: "0.7.0".into(),
        gpus: vec![GpuInfo {
            name: "NVIDIA GeForce RTX 3060".into(),
            vendor: "NVIDIA".into(),
            vram_mb: 12_288,
            driver_version: "32.0.15.6094".into(),
            kind: "discrete".into(),
        }],
        npus: vec![],
    }
}

#[test]
fn telemetry_sends_only_readings_when_nothing_else_changed() {
    use fleetview_shared::protocol::TelemetryDelta;
    let mut d = TelemetryDelta::default();
    let t = sample_telemetry();
    assert!(
        matches!(d.next(t.clone(), false, true, 60), AgentMsg::Telemetry(_)),
        "first report is full"
    );
    let mut busy = t.clone();
    busy.cpu_usage_pct = 80.0;
    busy.mem_used_mb = 12_000;
    busy.disks[0].available_gb = 200.0;
    let live = d.next(busy.clone(), false, true, 60);
    let AgentMsg::Metrics(m) = &live else {
        panic!("readings only: {live:?}")
    };
    assert_eq!(
        (m.cpu_usage_pct, m.mem_used_mb, m.disks_available_gb.clone()),
        (80.0, 12_000, vec![200.0])
    );
    // the bytes that travel: readings are a fraction of the full report
    let full = rmp_serde::to_vec_named(&AgentMsg::Telemetry(busy.clone()))
        .unwrap()
        .len();
    let small = rmp_serde::to_vec_named(&live).unwrap().len();
    println!("full report {full} bytes, readings {small} bytes");
    assert!(small * 3 < full, "{small} vs {full} bytes");
    // a new IP, an old master, or the master asking: the full report again
    let mut moved = busy.clone();
    moved.ip_addresses.push("10.0.0.5".into());
    assert!(matches!(
        d.next(moved.clone(), false, true, 60),
        AgentMsg::Telemetry(_)
    ));
    assert!(matches!(
        d.next(moved.clone(), true, true, 60),
        AgentMsg::Telemetry(_)
    ));
    assert!(matches!(
        d.next(moved.clone(), false, false, 60),
        AgentMsg::Telemetry(_)
    ));
    // and at least every `full_every` reports
    let mut d = TelemetryDelta::default();
    let kinds: Vec<bool> = (0..6)
        .map(|_| matches!(d.next(t.clone(), false, true, 3), AgentMsg::Telemetry(_)))
        .collect();
    assert_eq!(kinds, [true, false, false, true, false, false]);
}

#[test]
fn old_and_new_peers_understand_each_other() {
    // a master older than 0.7 sends HelloAck without `features`
    #[derive(serde::Serialize)]
    enum OldMasterMsg {
        HelloAck { accepted: bool, reason: String },
    }
    let bytes = rmp_serde::to_vec_named(&OldMasterMsg::HelloAck {
        accepted: true,
        reason: String::new(),
    })
    .unwrap();
    match rmp_serde::from_slice::<MasterMsg>(&bytes).unwrap() {
        MasterMsg::HelloAck {
            accepted, features, ..
        } => assert!(accepted && features.is_empty()),
        other => panic!("{other:?}"),
    }
    // an agent older than 0.7 sends telemetry without GPUs / NPUs
    #[derive(serde::Serialize)]
    struct OldTelemetry {
        hostname: String,
        os_version: String,
        logged_in_user: Option<String>,
        uptime_secs: u64,
        cpu_usage_pct: f32,
        cpu_name: String,
        cpu_cores: usize,
        mem_total_mb: u64,
        mem_used_mb: u64,
        disks: Vec<fleetview_shared::protocol::DiskInfo>,
        ip_addresses: Vec<String>,
        mac_addresses: Vec<String>,
        agent_version: String,
    }
    #[derive(serde::Serialize)]
    enum OldAgentMsg {
        Telemetry(OldTelemetry),
    }
    let n = sample_telemetry();
    let old = OldAgentMsg::Telemetry(OldTelemetry {
        hostname: n.hostname,
        os_version: n.os_version,
        logged_in_user: n.logged_in_user,
        uptime_secs: n.uptime_secs,
        cpu_usage_pct: n.cpu_usage_pct,
        cpu_name: n.cpu_name,
        cpu_cores: n.cpu_cores,
        mem_total_mb: n.mem_total_mb,
        mem_used_mb: n.mem_used_mb,
        disks: n.disks,
        ip_addresses: n.ip_addresses,
        mac_addresses: n.mac_addresses,
        agent_version: "0.6.0".into(),
    });
    let v = rmp_serde::to_vec_named(&old).unwrap();
    match rmp_serde::from_slice::<AgentMsg>(&v).unwrap() {
        AgentMsg::Telemetry(t) => {
            assert!(t.gpus.is_empty() && t.npus.is_empty() && t.hostname == "PC-001")
        }
        other => panic!("{other:?}"),
    }
}
