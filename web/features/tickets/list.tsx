import { t } from "../../i18n.ts";

export function Estimate({ points, size }: { points: number | null; size: string | null }) {
  if (points === null && size === null) return null;
  return (
    <span className="pill tabular-nums" title={t("Size · points")}>
      {[size, points].filter((v) => v !== null).join(" · ")}
    </span>
  );
}
