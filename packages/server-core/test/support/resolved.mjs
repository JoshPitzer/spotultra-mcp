export function resolved(value) {
  return { contract: value, enums: new Map(), provider: {}, entry: { provider: "fabric", reference_id: value.spotultraId, contract_sha256: `sha-${value.spotultraId}` } };
}
