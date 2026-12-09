export function toolResult(value: unknown, isError: boolean, contentType: "text") {
  return { isError, content: [{ type: contentType, text: JSON.stringify(value) }] };
}
