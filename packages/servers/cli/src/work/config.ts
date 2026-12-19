import steps from "../../config/work/steps.json" with { type: "json" };
import { exchange } from "../shared/config.js";

export const workConfig = { ...steps, controls: exchange.controls };
