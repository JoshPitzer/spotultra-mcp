import errors from "../../config/server/errors.json" with { type: "json" };
import format from "../../config/server/format.json" with { type: "json" };
import { presentationConfig } from "../presentation/config.js";

export const serverConfig = { errors: { ...presentationConfig.errors, ...errors }, format: { ...presentationConfig.format, ...format } };
