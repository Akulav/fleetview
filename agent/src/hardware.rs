//! Graphics adapters and NPUs, from Windows' own device list: every *present* device of the Display and
//! ComputeAccelerator classes (SetupAPI), whatever the vendor. Video memory and driver version come from the
//! device's driver key, the same values Task Manager and dxdiag show. No WMI, no PowerShell.

use fleetview_shared::protocol::GpuInfo;
use windows::core::GUID;
use windows::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
    SetupDiGetDeviceRegistryPropertyW, DIGCF_PRESENT, SETUP_DI_REGISTRY_PROPERTY, SPDRP_DEVICEDESC,
    SPDRP_DRIVER, SPDRP_HARDWAREID, SPDRP_MFG, SP_DEVINFO_DATA,
};
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

/// GUID_DEVCLASS_DISPLAY
const DISPLAY: GUID = GUID::from_u128(0x4d36e968_e325_11ce_bfc1_08002be10318);
/// GUID_DEVCLASS_COMPUTEACCELERATOR (NPUs: Intel AI Boost, AMD IPU / Ryzen AI, Qualcomm Hexagon)
const COMPUTE_ACCELERATOR: GUID = GUID::from_u128(0xf01a9d53_3ff6_48d2_9f97_c8a7004be10c);

struct Device {
    name: String,
    hardware_id: String,
    manufacturer: String,
    driver_key: String,
}

fn present_devices(class: &GUID) -> Vec<Device> {
    let mut out = Vec::new();
    // SAFETY: a device-info set is created, read with correctly sized buffers and destroyed below.
    unsafe {
        let Ok(set) = SetupDiGetClassDevsW(Some(class), None, None, DIGCF_PRESENT) else {
            return out;
        };
        let mut i = 0;
        loop {
            let mut info = SP_DEVINFO_DATA {
                cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32,
                ..Default::default()
            };
            if SetupDiEnumDeviceInfo(set, i, &mut info).is_err() {
                break;
            }
            i += 1;
            let prop = |p: SETUP_DI_REGISTRY_PROPERTY| -> String {
                let mut buf = [0u8; 1024];
                let mut needed = 0u32;
                if SetupDiGetDeviceRegistryPropertyW(
                    set,
                    &info,
                    p,
                    None,
                    Some(&mut buf),
                    Some(&mut needed),
                )
                .is_err()
                {
                    return String::new();
                }
                let len = (needed as usize).min(buf.len()) / 2;
                let wide: Vec<u16> = buf[..len * 2]
                    .chunks(2)
                    .filter_map(|c| <[u8; 2]>::try_from(c).ok())
                    .map(u16::from_le_bytes)
                    .collect();
                // REG_SZ / the first string of a REG_MULTI_SZ
                let end = wide.iter().position(|&c| c == 0).unwrap_or(wide.len());
                String::from_utf16_lossy(&wide[..end]).trim().to_string()
            };
            out.push(Device {
                name: prop(SPDRP_DEVICEDESC),
                hardware_id: prop(SPDRP_HARDWAREID),
                manufacturer: prop(SPDRP_MFG),
                driver_key: prop(SPDRP_DRIVER),
            });
        }
        let _ = SetupDiDestroyDeviceInfoList(set);
    }
    out
}

/// Vendor from the PCI vendor id in the hardware id, else from the driver's manufacturer.
pub fn vendor(hardware_id: &str, manufacturer: &str) -> String {
    let id = hardware_id.to_ascii_uppercase();
    let by_id = [
        ("VEN_10DE", "NVIDIA"),
        ("VEN_1002", "AMD"),
        ("VEN_1022", "AMD"),
        ("VEN_8086", "Intel"),
        ("VEN_5143", "Qualcomm"),
        ("VEN_QCOM", "Qualcomm"),
        ("VEN_1414", "Microsoft"),
        ("VEN_15AD", "VMware"),
        ("VEN_80EE", "VirtualBox"),
        ("VEN_1AF4", "Red Hat (virtio)"),
        ("VEN_1234", "QEMU"),
    ];
    if let Some((_, v)) = by_id.iter().find(|(k, _)| id.contains(k)) {
        return v.to_string();
    }
    let m = manufacturer.trim();
    if m.to_ascii_lowercase().contains("advanced micro devices") {
        "AMD".into()
    } else {
        m.to_string()
    }
}

/// `discrete`, `integrated` or `virtual`, from where the adapter sits and what it is called.
pub fn kind(name: &str, hardware_id: &str, vendor: &str) -> &'static str {
    let n = name.to_ascii_lowercase();
    // (Snapdragon GPUs sit on ACPI, not PCI)
    let id = hardware_id.to_ascii_uppercase();
    let physical = id.starts_with("PCI\\") || id.starts_with("ACPI\\");
    if !physical
        || vendor == "Microsoft"
        || ["VMware", "VirtualBox", "QEMU", "Red Hat (virtio)"].contains(&vendor)
        || n.contains("basic display")
        || n.contains("remote display")
        || n.contains("indirect")
    {
        return "virtual";
    }
    let integrated = match vendor {
        // UHD / Iris / "Intel(R) Graphics" / Arc(TM) Graphics and Arc 1xxV/2xxV/xxxH in Core Ultra
        "Intel" => {
            !(n.contains("arc")
                && (n.contains(" a3")
                    || n.contains(" a5")
                    || n.contains(" a7")
                    || n.contains(" b5")
                    || n.contains(" b7")
                    || n.contains("pro a")))
        }
        // APUs: "Radeon(TM) Graphics", "Radeon 780M Graphics", "Radeon 8060S Graphics", "Vega 8 Graphics"
        "AMD" => {
            let words: Vec<&str> = n
                .split(|c: char| !c.is_ascii_alphanumeric())
                .filter(|w| !w.is_empty())
                .collect();
            let apu_model = words.iter().any(|w| {
                w.len() >= 4
                    && w.ends_with(['m', 's'])
                    && w[..w.len() - 1].chars().all(|c| c.is_ascii_digit())
            });
            n.contains("vega") && n.contains("graphics")
                || apu_model
                || (n.contains("radeon")
                    && n.ends_with("graphics")
                    && !n.contains(" rx ")
                    && !n.contains(" pro "))
        }
        "Qualcomm" => true,
        _ => false,
    };
    if integrated {
        "integrated"
    } else {
        "discrete"
    }
}

/// Dedicated video memory (MiB) and driver version from the adapter's driver key under Control\Class.
fn driver_details(driver_key: &str) -> (u64, String) {
    let path = format!(r"SYSTEM\CurrentControlSet\Control\Class\{driver_key}");
    let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(path, KEY_READ) else {
        return (0, String::new());
    };
    // QWORD on current drivers (cards over 4 GiB); older ones only have the DWORD / binary value
    let bytes: u64 = k
        .get_value::<u64, _>("HardwareInformation.qwMemorySize")
        .ok()
        .or_else(|| {
            k.get_value::<u32, _>("HardwareInformation.MemorySize")
                .ok()
                .map(u64::from)
        })
        .or_else(|| {
            k.get_raw_value("HardwareInformation.MemorySize")
                .ok()
                .filter(|v| v.bytes.len() >= 4)
                .map(|v| {
                    u32::from_le_bytes([v.bytes[0], v.bytes[1], v.bytes[2], v.bytes[3]]) as u64
                })
        })
        .unwrap_or(0);
    let version: String = k.get_value("DriverVersion").unwrap_or_default();
    (bytes / (1024 * 1024), version)
}

/// Every graphics adapter present, physical ones first (discrete before integrated).
pub fn gpus() -> Vec<GpuInfo> {
    let mut out: Vec<GpuInfo> = present_devices(&DISPLAY)
        .into_iter()
        .filter(|d| !d.name.is_empty())
        .map(|d| {
            let vendor = vendor(&d.hardware_id, &d.manufacturer);
            let (vram_mb, driver_version) = driver_details(&d.driver_key);
            GpuInfo {
                kind: kind(&d.name, &d.hardware_id, &vendor).to_string(),
                name: d.name,
                vendor,
                vram_mb,
                driver_version,
            }
        })
        .collect();
    let rank = |k: &str| match k {
        "discrete" => 0,
        "integrated" => 1,
        _ => 2,
    };
    out.sort_by(|a, b| {
        rank(&a.kind)
            .cmp(&rank(&b.kind))
            .then(b.vram_mb.cmp(&a.vram_mb))
    });
    // remote-desktop sessions add one virtual adapter each: list it once
    out.dedup_by(|a, b| a.kind == "virtual" && a.name == b.name);
    out
}

/// NPUs present, by name.
pub fn npus() -> Vec<String> {
    let mut v: Vec<String> = present_devices(&COMPUTE_ACCELERATOR)
        .into_iter()
        .map(|d| d.name)
        .filter(|n| !n.is_empty())
        .collect();
    v.sort();
    v.dedup();
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vendors_and_kinds() {
        let cases = [
            (
                "NVIDIA GeForce RTX 4070",
                r"PCI\VEN_10DE&DEV_2786",
                "NVIDIA",
                "NVIDIA",
                "discrete",
            ),
            (
                "NVIDIA GeForce MX450",
                r"PCI\VEN_10DE&DEV_1F97",
                "NVIDIA",
                "NVIDIA",
                "discrete",
            ),
            (
                "AMD Radeon RX 9070 XT",
                r"PCI\VEN_1002&DEV_7550",
                "Advanced Micro Devices, Inc.",
                "AMD",
                "discrete",
            ),
            (
                "AMD Radeon(TM) Graphics",
                r"PCI\VEN_1002&DEV_13C0",
                "Advanced Micro Devices, Inc.",
                "AMD",
                "integrated",
            ),
            (
                "AMD Radeon 780M Graphics",
                r"PCI\VEN_1002&DEV_15BF",
                "Advanced Micro Devices, Inc.",
                "AMD",
                "integrated",
            ),
            (
                "AMD Radeon 8060S Graphics",
                r"PCI\VEN_1002&DEV_1586",
                "Advanced Micro Devices, Inc.",
                "AMD",
                "integrated",
            ),
            (
                "AMD Radeon PRO W7900",
                r"PCI\VEN_1002&DEV_7448",
                "Advanced Micro Devices, Inc.",
                "AMD",
                "discrete",
            ),
            (
                "Intel(R) UHD Graphics 770",
                r"PCI\VEN_8086&DEV_4680",
                "Intel Corporation",
                "Intel",
                "integrated",
            ),
            (
                "Intel(R) Arc(TM) Graphics",
                r"PCI\VEN_8086&DEV_7D55",
                "Intel Corporation",
                "Intel",
                "integrated",
            ),
            (
                "Intel(R) Arc(TM) A770 Graphics",
                r"PCI\VEN_8086&DEV_56A0",
                "Intel Corporation",
                "Intel",
                "discrete",
            ),
            (
                "Intel(R) Arc(TM) B580 Graphics",
                r"PCI\VEN_8086&DEV_E20B",
                "Intel Corporation",
                "Intel",
                "discrete",
            ),
            (
                "Qualcomm(R) Adreno(TM) X1-85 GPU",
                r"ACPI\VEN_QCOM&DEV_0C36",
                "Qualcomm",
                "Qualcomm",
                "integrated",
            ),
            (
                "Microsoft Basic Display Adapter",
                r"PCI\VEN_1414&DEV_008C",
                "(Standard display types)",
                "Microsoft",
                "virtual",
            ),
            (
                "Microsoft Remote Display Adapter",
                "RdpIdd_IndirectDisplay",
                "Microsoft",
                "Microsoft",
                "virtual",
            ),
            (
                "VMware SVGA 3D",
                r"PCI\VEN_15AD&DEV_0405",
                "VMware, Inc.",
                "VMware",
                "virtual",
            ),
        ];
        for (name, hw, mfg, v, k) in cases {
            let vend = vendor(hw, mfg);
            assert_eq!(vend, v, "{name}");
            assert_eq!(kind(name, hw, &vend), k, "{name}");
        }
    }

    /// The adapters of the PC running the tests are read for real (whatever they are).
    #[test]
    fn reads_this_pcs_adapters() {
        let g = gpus();
        eprintln!("{g:#?}\nNPUs: {:?}", npus());
        assert!(g.iter().all(|a| !a.name.is_empty() && !a.kind.is_empty()));
    }
}
