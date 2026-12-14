import React from "react";
import type { ModelSource } from "@/lib/model-source";
import { TEXT_LINK } from "@/components/home/SitePage";

/*
 * Who made a car's or circuit's model, as plain text for the /cars and /circuits pages: the same credit the game's
 * Source chip shows (SourceChip.tsx), drawn on the server so it reads without any script.
 */

const SMALL = "lc-body m-0 max-w-[68ch] text-lc-ui leading-[1.55] text-lc-fog";

const Out: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <a href={href} target="_blank" rel="noopener" className={TEXT_LINK}>
    {children}
  </a>
);

/** A credit with no licence (Dunsfold's conversion was released without one) */
const NO_LICENCE = "no licence stated";

/** "A sentence." whether or not the text already ends in a full stop */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

export const CatalogueCredit: React.FC<{ label: string; source: ModelSource }> = ({ label, source }) => (
  <>
    <p className={SMALL}>
      {label}: {source.url ? <Out href={source.url}>{source.title}</Out> : source.title} by{" "}
      {source.authorUrl ? <Out href={source.authorUrl}>{source.author}</Out> : source.author},{" "}
      {source.licenseUrl ? <Out href={source.licenseUrl}>{source.license}</Out> : source.license || NO_LICENCE}.
      {source.note ? ` ${sentence(source.note)}` : null}
      {source.support ? (
        <>
          {" "}
          <Out href={source.support.url}>Support {source.author}</Out> ({source.support.via}).
        </>
      ) : null}
    </p>
    {source.model ? (
      <p className={SMALL}>
        3D model: <Out href={source.model.url}>{source.model.title}</Out> by {source.model.author},{" "}
        {source.model.licenseUrl ? <Out href={source.model.licenseUrl}>{source.model.license}</Out> : source.model.license}.
      </p>
    ) : null}
    {source.sound ? (
      <p className={SMALL}>
        Sound:{" "}
        {source.sound.title ? (
          <>
            <Out href={source.sound.url}>{source.sound.title}</Out> by {source.sound.author}
          </>
        ) : (
          <Out href={source.sound.url}>{source.sound.author}</Out>
        )}
        .
      </p>
    ) : null}
  </>
);
