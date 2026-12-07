import type { Config, Field } from "./types";

export const HOURS = 730;
export const MONTH_S = HOURS * 3600;
export const perMillion = (rps: number, price: number) => (rps * MONTH_S * price) / 1e6;
export const n = (c: Config, k: string) => Number(c[k] ?? 0);
export const b = (c: Config, k: string) => Boolean(c[k]);
export const s = (c: Config, k: string) => String(c[k] ?? "");

export const azs: Field = {
  key: "azs",
  label: "Availability Zones",
  kind: "select",
  options: [
    { value: "1", label: "1 AZ" },
    { value: "2", label: "2 AZs" },
    { value: "3", label: "3 AZs" },
  ],
};
export const encrypted: Field = { key: "encrypted", label: "Encryption at rest", kind: "toggle" };
export const spreadSurvival = (c: Config) => {
  const z = n(c, "azs");
  return z <= 1 ? 0 : (z - 1) / z;
};

