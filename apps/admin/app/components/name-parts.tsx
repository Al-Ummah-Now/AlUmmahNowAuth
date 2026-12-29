import { Fragment } from "react";

/** A permission's or scope's name ("content:moderate"): it may take a new line after a colon, never inside a word first. */
export function NameParts({ name }: { name: string }) {
  return <>{name.split(":").map((part, i) => <Fragment key={i}>{i > 0 && <>:<wbr /></>}{part}</Fragment>)}</>;
}
