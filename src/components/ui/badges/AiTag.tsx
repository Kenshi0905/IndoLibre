import React from "react";
import { useTranslations } from "use-intl/react";
import { Badge, type BadgeSize } from "../Badge";

/** Marks a private room's AI driver (its row in the lobby, the tower or the results): "AI", outlined */
export const AiTag: React.FC<{ size?: BadgeSize; className?: string; title?: string }> = ({ size = "md", className = "", title }) => {
  const tx = useTranslations("common.badges");
  return (
    <Badge variant="outline" size={size} className={className} title={title}>
      {tx("ai")}
    </Badge>
  );
};
