import React from "react";
import type { VerdictTier } from "../types";

const TIER_LABELS: Record<VerdictTier, string> = {
  VERIFIED: "Verified",
  MOSTLY_TRUE: "Mostly True",
  MIXED: "Mixed",
  MISLEADING: "Misleading",
  FALSE: "False",
  UNVERIFIED: "Unverified",
};

interface TierBadgeProps {
  tier: VerdictTier;
  size?: "sm" | "lg";
}

export const TierBadge: React.FC<TierBadgeProps> = ({ tier, size = "sm" }) => {
  return (
    <span className={`tier-badge tier-${tier.toLowerCase()} tier-${size}`}>
      {TIER_LABELS[tier]}
    </span>
  );
};
