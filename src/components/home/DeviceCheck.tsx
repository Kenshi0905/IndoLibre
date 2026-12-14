"use client";

import React, { useCallback, useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import type { IconName } from "@/components/ui/icons/registry";
import { evaluateDevice, probeDevice, type CheckTone, type DeviceCheckResult, type DeviceTier } from "@/lib/device-check";

const TIER_TONE: Record<DeviceTier, BadgeTone> = {
  ultra: "best",
  recommended: "good",
  minimum: "warn",
  unsupported: "bad",
};

const TIER_ICON: Record<DeviceTier, IconName> = {
  ultra: "success",
  recommended: "success",
  minimum: "warning",
  unsupported: "error",
};

const ROW_ICON: Record<CheckTone, IconName> = {
  good: "check",
  warn: "warning",
  bad: "error",
  neutral: "info",
};

const ROW_ICON_CLASS: Record<CheckTone, string> = {
  good: "text-lc-gain",
  warn: "text-lc-caution",
  bad: "text-lc-loss-ink",
  neutral: "text-lc-slate",
};

/**
 * On-demand local hardware check on /download: tests WebGL2, WebAssembly, GPU class, compressed textures, WebGPU,
 * CPU/RAM hints and WebHID in the visitor's browser without sending or saving anything.
 */
export const DeviceCheck: React.FC = () => {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<DeviceCheckResult | null>(null);
  /** The browser stopped the probe part way (a blocked API that throws): likely the devices the check is for */
  const [failed, setFailed] = useState(false);

  const runCheck = useCallback(async () => {
    setChecking(true);
    try {
      const probe = await probeDevice();
      setResult(evaluateDevice(probe));
      setFailed(false);
    } catch (error) {
      console.warn("[device check]", error);
      setResult(null);
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }, []);

  return (
    <div className="flex flex-col gap-4 rounded-lc-card border border-lc-line bg-lc-well p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="lc-h3 m-0 text-lc-chalk">
              {result ? result.headline : failed ? "Couldn't check this device" : "Check this device"}
            </h3>
            {result ? (
              <Badge tone={TIER_TONE[result.tier]} size="sm" icon={TIER_ICON[result.tier]}>
                {result.badge}
              </Badge>
            ) : null}
          </div>
          <p className="lc-body m-0 max-w-[66ch] text-lc-fog">
            {result
              ? result.summary
              : failed
                ? "This browser stopped the check before it finished, which usually means it can't run the game. Try an up-to-date Chrome, Edge or Firefox with hardware acceleration on."
                : "Test this browser and graphics card against the specs below. Everything runs locally; nothing is sent or saved."}
          </p>
        </div>

        <Button
          onClick={runCheck}
          disabled={checking}
          variant={result || failed ? "secondary" : "primary"}
          size="md"
          icon={<Icon name={checking ? "downloading" : result || failed ? "refresh" : "flyingLap"} />}
        >
          {checking ? "Checking..." : result || failed ? "Check again" : "Check my device"}
        </Button>
      </div>

      {result ? (
        <div className="flex flex-col gap-4 border-t border-lc-line pt-4">
          {result.suggestedPreset ? (
            <p className="lc-mono m-0 text-[12px] text-lc-fog">
              Suggested starting preset:{" "}
              <span className="font-semibold text-lc-chalk">{result.suggestedPreset}</span>
              {" · "}Automatic quality On
            </p>
          ) : null}

          <dl className="m-0 grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
            {result.rows.map((row) => (
              <div key={row.id} className="flex items-start gap-2.5">
                <Icon name={ROW_ICON[row.tone]} size="sm" className={`mt-0.5 shrink-0 ${ROW_ICON_CLASS[row.tone]}`} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <dt className="lc-lbl">{row.label}</dt>
                  <dd className="lc-body m-0 break-words text-lc-chalk">{row.value}</dd>
                </div>
              </div>
            ))}
          </dl>

          {result.tips.length > 0 ? (
            <ul className="lc-body m-0 flex list-disc flex-col gap-1.5 border-t border-lc-line pt-3 ps-5 text-lc-fog marker:text-lc-dim">
              {result.tips.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
