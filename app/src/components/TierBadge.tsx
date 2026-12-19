import { CheckCircle2, CircleHelp, CircleX, TriangleAlert } from "lucide-react";
import { badge } from "../findings";
import type { ClaimVerdict } from "../types";

export function TierBadge({ claim }: { claim: ClaimVerdict }) {
  const tier = claim.tier;
  const Icon =
    tier === "FALSE"
      ? CircleX
      : tier === "UNVERIFIED"
        ? CircleHelp
        : tier === "MIXED" || tier === "MISLEADING"
          ? TriangleAlert
          : CheckCircle2;
  return (
    <span className={`badge ${tier}`}>
      <Icon size={16} />
      {badge(claim)}
    </span>
  );
}
