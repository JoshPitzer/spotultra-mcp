import { stdioConfig } from "./config.js";

const encoding = stdioConfig.reader.encoding as BufferEncoding;

export const byteOf = (text: string): number => Buffer.from(text, encoding)[0]!;
