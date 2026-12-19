"use client";

import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useLocale, useT } from "@/components/i18n-provider";

export function LanguageToggle({ className, showLabel = false }: { className?: string; showLabel?: boolean }) {
  const { locale, setLocale } = useLocale();
  const t = useT();
  const next = locale === "nb" ? "en" : "nb";
  const label = locale === "nb" ? "Norsk (nb)" : "English (en)";

  return (
    <Button
      variant="ghost"
      size={showLabel ? "default" : "icon"}
      type="button"
      onClick={() => setLocale(next)}
      aria-label={t("Switch language")}
      title={`${t("Language")}: ${label}`}
      className={cn("text-muted", showLabel && "w-full justify-start px-2 text-xs", className)}
    >
      <Languages className="size-4" />
      {showLabel && <span>{label}</span>}
    </Button>
  );
}
