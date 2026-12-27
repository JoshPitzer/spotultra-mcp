import type { LocalFile, OperationFileReader } from "../../ports/index.js";
import { shared } from "../../shared/config.js";
import { contentWriter, fillingWriter } from "../content.js";
import { executorConfig } from "./config.js";
import { refuseAbsent, refuseRead } from "./file-refusals.js";

const files = executorConfig.files;

export async function jsonValue(reader: Pick<OperationFileReader, "chunks">, slot: string, file: LocalFile, fill?: Readonly<Record<string, string>>): Promise<unknown> {
  const filling = fill === undefined ? undefined : fillingWriter(files.written.bytes, fill);
  const writing = filling ?? contentWriter(files.written.bytes);
  const pieces: Uint8Array[] = [];
  try {
    for await (const chunk of reader.chunks(file.location, undefined, undefined, file.revision)) pieces.push(writing.push(chunk).text);
    pieces.push(writing.end().text);
    refuseAbsent(filling, slot, file);
    return JSON.parse(new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(Buffer.concat(pieces)));
  } catch (error) {
    return refuseRead(error, slot, files.messages.not_json);
  }
}
