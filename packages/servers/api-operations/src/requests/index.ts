export { composeRequest } from "./compose.js";
export { resolveRequestSlots } from "./slots.js";
export { validateValue } from "./validation.js";
export { escaped as escapedXml } from "./xml.js";
export { isBinaryBody, multipartBody, multipartContentType } from "./binary.js";
export { RequestCompositionError } from "./types.js";
export type { RequestEnum, RequestSlot, RequestLimits, RequestViolation, ResolvedDescriptor, ResolvedMember, SensitiveInputBindings, RequestWirePolicy, ComposeRequestInput, ComposedOperationRequest, BodyFile, StreamedBody } from "./types.js";
