"use client";

import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocale, useT } from "@/components/i18n-provider";

export function LanguageToggle({ className }: { className?: string }) {
  const { locale, setLocale } = useLocale();
  const t = useT();
  const next = locale === "nb" ? "en" : "nb";
  const label = locale === "nb" ? "Norsk (nb)" : "English (en)";

  return (
    <Button
      variant="ghost"
      size="icon"
      type="button"
      onClick={() => setLocale(next)}
      aria-label={t("Switch language")}
      title={`${t("Language")}: ${label}`}
      className={className}
    >
      <Languages className="size-4" />
    </Button>
  );
}
