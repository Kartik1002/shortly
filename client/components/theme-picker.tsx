"use client";
import { useSyncExternalStore } from "react";
import { chooseTheme, currentTheme, onThemeChange, type Theme, THEMES } from "@/lib/theme";

const LABEL: Record<Theme, string> = { device: "Device theme", light: "Light", dark: "Dark" };

export function ThemePicker() {
  const theme = useSyncExternalStore(onThemeChange, currentTheme, () => "device" as const);
  return (
    <select className="theme" aria-label="Theme" value={theme} onChange={(event) => chooseTheme(event.target.value as Theme)}>
      {THEMES.map((value) => <option key={value} value={value}>{LABEL[value]}</option>)}
    </select>
  );
}
