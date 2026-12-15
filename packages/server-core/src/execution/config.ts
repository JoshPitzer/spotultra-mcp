import addresses from "../../config/execution/addresses.json" with { type: "json" };
import argumentNames from "../../config/execution/arguments.json" with { type: "json" };
import codes from "../../config/execution/codes.json" with { type: "json" };
import downloads from "../../config/execution/downloads.json" with { type: "json" };
import invoke from "../../config/execution/invoke.json" with { type: "json" };
import references from "../../config/execution/executor/references.json" with { type: "json" };
import files from "../../config/execution/files.json" with { type: "json" };
import form from "../../config/execution/form.json" with { type: "json" };
import projection from "../../config/execution/projection.json" with { type: "json" };
import results from "../../config/execution/results.json" with { type: "json" };
import serviceErrors from "../../config/execution/service-errors.json" with { type: "json" };
import settings from "../../config/execution/settings.json" with { type: "json" };
import sqlToken from "../../config/execution/sql-token.json" with { type: "json" };
import tickets from "../../config/execution/tickets.json" with { type: "json" };
import transport from "../../config/execution/transport.json" with { type: "json" };
import valueDirectory from "../../config/execution/value-directory.json" with { type: "json" };
import xml from "../../config/execution/xml.json" with { type: "json" };

export const executionConfig = { files, form, addresses, arguments: argumentNames, codes, downloads, invoke, projection, references, results, service_errors: serviceErrors, settings, sql_token: sqlToken, tickets, transport, value_directory: valueDirectory, xml };
