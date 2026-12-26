import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { ExternalLink, GraduationCap, Info, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { settingsApi } from "@/lib/api";
import { toast } from "@/lib/toast";
import { startOnboardingTour } from "@/lib/onboardingTour";
import frameaiLogo from "@/assets/icons/logo.svg";

interface AboutSectionProps {
  isPortable: boolean;
  autoUpdateEnabled?: boolean;
  onAutoSave?: (updates: { autoUpdateEnabled: boolean }) => Promise<boolean>;
}

export function AboutSection({ isPortable }: AboutSectionProps) {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    void getVersion()
      .then((value) => {
        if (active) setVersion(value);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="divide-y divide-border overflow-hidden rounded-panel border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-4 px-5 py-4">
        <img
          src={frameaiLogo}
          alt=""
          draggable={false}
          className="h-10 w-10 shrink-0 p-1"
        />
        <div className="min-w-0 flex-1">
          <div className="text-title text-fg-1">FrameAI</div>
          <div className="flex flex-wrap items-center gap-2 text-caption text-fg-2">
            {loading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <span className="tabular-nums">{`${t("common.version")} v${version ?? t("common.unknown")}`}</span>
            )}
            {isPortable && (
              <Badge
                variant="secondary"
                className="gap-1 px-1.5 py-0 text-badge"
              >
                <Info className="h-3 w-3" />
                {t("settings.portableMode")}
              </Badge>
            )}
          </div>
        </div>
      </div>
      <div className="px-5 py-4 text-caption text-fg-2">
        {t("frameai.upstreamCredit", {
          defaultValue: "Based on CC Switch v4.0.62 · MIT License",
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-5 py-4">
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => {
            void settingsApi
              .openExternal("https://github.com/helloasv/FrameAI/releases")
              .catch(() => toast.error(t("settings.openReleaseNotesFailed")));
          }}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {t("settings.releaseNotes")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={startOnboardingTour}
        >
          <GraduationCap className="h-3.5 w-3.5" />
          {t("tutorial.open")}
        </Button>
      </div>
    </div>
  );
}
