import binary from "../../config/requests/binary.json" with { type: "json" };
import credentials from "../../config/requests/credentials.json" with { type: "json" };
import enums from "../../config/requests/enums.json" with { type: "json" };
import errors from "../../config/requests/errors.json" with { type: "json" };
import fixedValues from "../../config/requests/fixed-values.json" with { type: "json" };
import formats from "../../config/requests/formats.json" with { type: "json" };
import secrets from "../../config/requests/secrets.json" with { type: "json" };
import spooled from "../../config/requests/spooled.json" with { type: "json" };
import sqlToken from "../../config/requests/sql-token.json" with { type: "json" };
import violations from "../../config/requests/violations.json" with { type: "json" };
import wire from "../../config/requests/wire.json" with { type: "json" };
import xml from "../../config/requests/xml.json" with { type: "json" };

export const requestsConfig = { binary, credentials, enums, errors, fixed_values: fixedValues, formats, secrets, spooled, sql_token: sqlToken, violations, wire, xml };
