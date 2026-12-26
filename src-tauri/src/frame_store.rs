//! Local pricing assumptions and user-managed promotion. No purchases or account delivery.
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, net::IpAddr, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

static STORE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogItem {
    id: String,
    category: String,
    name: String,
    #[serde(default)]
    note: String,
    price: Option<f64>,
    cost: Option<f64>,
    usd: Option<f64>,
    #[serde(default)]
    fee_usd: f64,
    market: Option<f64>,
    market_usd: Option<f64>,
    #[serde(default)]
    reference_only: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PriceOverride {
    price: Option<f64>,
    cost: Option<f64>,
    commission_percent: Option<f64>,
    target_margin_percent: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoreSettings {
    fx: f64,
    fee_percent: f64,
    commission_percent: f64,
    target_margin_percent: f64,
    promotion_title: String,
    promotion_url: String,
    overrides: BTreeMap<String, PriceOverride>,
}

impl Default for StoreSettings {
    fn default() -> Self {
        Self {
            fx: 7.0,
            fee_percent: 0.0,
            commission_percent: 0.0,
            target_margin_percent: 20.0,
            promotion_title: "FrameAI · 套餐与软件下载".into(),
            promotion_url: "https://ai.thelinkfx.com/#catalog".into(),
            overrides: BTreeMap::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreSnapshot {
    items: Vec<CatalogItem>,
    settings: StoreSettings,
    internal_catalog: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seed {
    items: Vec<CatalogItem>,
    fx: f64,
    fee_percent: f64,
}

fn seed() -> Result<Seed, String> {
    #[cfg(feature = "internal-catalog")]
    let content = include_str!(env!("FRAMEAI_INTERNAL_CATALOG"));
    #[cfg(not(feature = "internal-catalog"))]
    let content = include_str!("../catalog.public.json");
    serde_json::from_str(content).map_err(|_| "产品目录格式无效".into())
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("frame-store.json"))
        .map_err(|_| "无法访问用户数据目录".into())
}

fn safe_url(value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Ok(());
    }
    let url = url::Url::parse(value).map_err(|_| "推广链接须为完整 HTTPS 地址")?;
    let host = url.host_str().ok_or("推广链接缺少域名")?;
    if value.len() > 2048
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some_and(|port| port != 443)
        || !host.contains('.')
        || host.ends_with('.')
        || host.parse::<IpAddr>().is_ok()
        || [".localhost", ".local", ".internal", ".test", ".invalid"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
        || value.chars().any(char::is_control)
    {
        return Err("仅支持无凭据、标准端口的公开 HTTPS 域名链接".into());
    }
    Ok(())
}

fn valid_number(value: f64, max: f64) -> bool {
    value.is_finite() && (0.0..=max).contains(&value)
}

fn validate(settings: &StoreSettings, items: &[CatalogItem]) -> Result<(), String> {
    if !valid_number(settings.fx, 1000.0)
        || settings.fx == 0.0
        || !valid_number(settings.fee_percent, 100.0)
        || !valid_number(settings.commission_percent, 100.0)
        || !valid_number(settings.target_margin_percent, 99.0)
        || settings.promotion_title.trim().is_empty()
        || settings.promotion_title.chars().count() > 80
    {
        return Err("请检查汇率、比例及推广标题（最多 80 字）".into());
    }
    safe_url(&settings.promotion_url)?;
    for (id, entry) in &settings.overrides {
        if !items
            .iter()
            .any(|item| item.id == *id && !item.reference_only)
        {
            return Err("只读参考项目不能设置销售报价".into());
        }
        for value in [entry.price, entry.cost].into_iter().flatten() {
            if !valid_number(value, 1_000_000_000.0) {
                return Err("金额必须为有效的非负数".into());
            }
        }
        if entry
            .commission_percent
            .is_some_and(|v| !valid_number(v, 100.0))
            || entry
                .target_margin_percent
                .is_some_and(|v| !valid_number(v, 99.0))
        {
            return Err("提成须为 0–100%，目标利润率须为 0–99%".into());
        }
    }
    Ok(())
}

fn read_settings(app: &AppHandle, seed: &Seed) -> Result<StoreSettings, String> {
    let file = path(app)?;
    let settings = match fs::read(&file) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "本地推广设置损坏；原文件已保留")?
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => StoreSettings {
            fx: seed.fx,
            fee_percent: seed.fee_percent,
            ..StoreSettings::default()
        },
        Err(_) => return Err("无法读取本地推广设置；原文件已保留".into()),
    };
    validate(&settings, &seed.items)?;
    Ok(settings)
}

#[tauri::command]
pub fn frame_store_load(app: AppHandle) -> Result<StoreSnapshot, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "设置暂不可用")?;
    let seed = seed()?;
    Ok(StoreSnapshot {
        settings: read_settings(&app, &seed)?,
        items: seed.items,
        internal_catalog: cfg!(feature = "internal-catalog"),
    })
}

#[tauri::command]
pub fn frame_store_save(app: AppHandle, settings: StoreSettings) -> Result<StoreSettings, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "设置暂不可用")?;
    let catalog = seed()?;
    validate(&settings, &catalog.items)?;
    // A corrupt existing file is never silently overwritten.
    read_settings(&app, &catalog)?;
    let file = path(&app)?;
    fs::create_dir_all(file.parent().ok_or("用户目录无效")?).map_err(|_| "无法创建用户目录")?;
    let bytes = serde_json::to_vec_pretty(&settings).map_err(|_| "设置序列化失败")?;
    let temporary = file.with_extension("json.tmp");
    fs::write(&temporary, &bytes).map_err(|_| "无法保存本地设置")?;
    if fs::read(&temporary).map_err(|_| "设置读回失败")? != bytes {
        return Err("设置读回不一致；原文件已保留".into());
    }
    fs::rename(&temporary, &file).map_err(|_| "无法替换本地设置；原文件已保留")?;
    read_settings(&app, &catalog)
}

#[tauri::command]
pub fn frame_store_open_promotion(app: AppHandle) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "设置暂不可用")?;
    let settings = read_settings(&app, &seed()?)?;
    safe_url(&settings.promotion_url)?;
    if settings.promotion_url.is_empty() {
        return Err("请先设置推广地址".into());
    }
    app.opener()
        .open_url(settings.promotion_url, None::<&str>)
        .map_err(|_| "无法打开推广地址".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_populated_and_settings_are_compatible() {
        let data = seed().expect("catalog must be bundled with this build");
        let settings = StoreSettings {
            fx: data.fx,
            fee_percent: data.fee_percent,
            ..Default::default()
        };
        validate(&settings, &data.items).unwrap();
        let ids: std::collections::HashSet<_> = data.items.iter().map(|i| &i.id).collect();
        assert_eq!(ids.len(), data.items.len());
        assert!(
            data.items
                .iter()
                .all(|i| !i.name.trim().is_empty() && !i.id.is_empty())
        );
        #[cfg(feature = "internal-catalog")]
        {
            assert!(ids.len() >= 39);
            for group in ["ChatGPT", "Claude", "Google AI", "Codex 点数"] {
                assert!(data.items.iter().any(|item| item.category == group));
            }
        }
        #[cfg(not(feature = "internal-catalog"))]
        assert!(ids.len() >= 10 && data.items.iter().all(|i| i.cost.is_none() && i.usd.is_none()));
    }

    #[test]
    fn promotion_requires_public_https_without_credentials() {
        assert!(safe_url("https://example.com/catalog").is_ok());
        for value in [
            "http://example.com",
            "https://user:pass@example.com",
            "https://127.0.0.1",
            "https://[::1]",
            "https://localhost",
            "https://demo.local",
            "https://example.com:8443",
            "javascript:alert(1)",
        ] {
            assert!(safe_url(value).is_err(), "{value}");
        }
    }

    #[test]
    fn reference_rows_reject_overrides_and_invalid_assumptions() {
        let item = CatalogItem {
            id: "reference".into(),
            category: "参考".into(),
            name: "合成参考".into(),
            note: String::new(),
            price: None,
            cost: None,
            usd: None,
            fee_usd: 0.0,
            market: None,
            market_usd: None,
            reference_only: true,
        };
        let mut settings = StoreSettings::default();
        assert!(validate(&settings, std::slice::from_ref(&item)).is_ok());
        settings
            .overrides
            .insert(item.id.clone(), PriceOverride::default());
        assert!(validate(&settings, &[item]).is_err());
        settings.overrides.clear();
        settings.fx = f64::NAN;
        assert!(validate(&settings, &[]).is_err());
    }
}
