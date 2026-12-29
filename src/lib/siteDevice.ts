import { supabase } from "./supabase";
import { getScannerDeviceIdentity } from "./scannerDeviceIdentity";

const db = () => supabase as any;

const NAME_KEY = "elestet-site-device-name";

export const getSiteDeviceId = () => getScannerDeviceIdentity().deviceId;

export const readCachedSiteDeviceName = () => {
  try {
    return (localStorage.getItem(NAME_KEY) ?? "").trim();
  } catch {
    return "";
  }
};

export const cacheSiteDeviceName = (name: string) => {
  const next = name.trim().slice(0, 80);
  if (!next) return;
  localStorage.setItem(NAME_KEY, next);
};

export const siteTimezone = () => {
  const offsetMin = -new Date().getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const hours = Math.floor(Math.abs(offsetMin) / 60);
  const minutes = Math.abs(offsetMin) % 60;
  const offset = minutes ? `UTC${sign}${hours}:${String(minutes).padStart(2, "0")}` : `UTC${sign}${hours}`;
  return {
    offset,
    name: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
  };
};

export const fetchSiteDeviceName = async () => {
  const status = await fetchSiteDeviceStatus();
  return status.name;
};

export const fetchSiteDeviceStatus = async () => {
  if (!supabase) return { available: false, name: readCachedSiteDeviceName() };
  const { data, error } = await db()
    .from("site_devices")
    .select("name")
    .eq("device_id", getSiteDeviceId())
    .maybeSingle();
  if (error) {
    if (/site_devices|schema cache|does not exist/i.test(error.message ?? "")) {
      return { available: false, name: readCachedSiteDeviceName() };
    }
    throw error;
  }
  const name = String(data?.name ?? "").trim();
  if (name) cacheSiteDeviceName(name);
  return { available: true, name };
};

export const saveSiteDeviceName = async (name: string) => {
  const next = name.trim().slice(0, 80);
  if (!next) throw new Error("Введите имя устройства");
  if (!supabase) throw new Error("Supabase is not configured");
  const { error } = await db().from("site_devices").upsert({
    device_id: getSiteDeviceId(),
    name: next,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  cacheSiteDeviceName(next);
  return next;
};

export const fetchSiteDeviceNames = async (deviceIds: string[]) => {
  const names: Record<string, string> = {};
  if (!supabase || !deviceIds.length) return names;
  const { data, error } = await db()
    .from("site_devices")
    .select("device_id,name")
    .in("device_id", deviceIds);
  if (error) {
    if (/site_devices|schema cache|does not exist/i.test(error.message ?? "")) return names;
    throw error;
  }
  (data ?? []).forEach((row: { device_id?: string; name?: string }) => {
    if (row.device_id && row.name) names[row.device_id] = String(row.name);
  });
  return names;
};
