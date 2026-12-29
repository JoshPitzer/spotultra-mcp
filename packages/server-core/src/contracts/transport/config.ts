import grammar from "../../../config/contracts/grammar.json" with { type: "json" };
import localSyntax from "../../../config/contracts/transport/syntax.json" with { type: "json" };

export const transportConfig = {
  grammar: { path_encoding: grammar.path_encoding, query_serialization: grammar.query_serialization, multipart_part_name: grammar.multipart_part_name, credential_modes: grammar.credential_modes, sensitivity: grammar.sensitivity, sql_token_encodings: grammar.sql_token_encodings, sql_token_template_token: grammar.sql_token_template_token },
  syntax: localSyntax,
};
