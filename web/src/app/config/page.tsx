import { ConfigForm } from "@/components/config-form";
import { ConfigFilesSection } from "@/components/config-files-section";
import { FontSettings } from "@/components/font-settings";

export const dynamic = "force-dynamic";

export default function ConfigPage() {
  return (
    <>
      <ConfigForm />
      <FontSettings />
      <ConfigFilesSection />
    </>
  );
}
