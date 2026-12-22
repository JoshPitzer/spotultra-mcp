const listing = { columns: ["Ordinal", "Kind", "Name", "Id", "PrettyName"], types: ["long", "string", "string", "string", "string"] };

export function kustoTable(columns, types, rows, name = "Table_0") {
  return { TableName: name, Columns: columns.map((ColumnName, index) => ({ ColumnName, DataType: "Any", ColumnType: types[index] })), Rows: rows };
}

export function kustoReply(...tables) {
  const status = kustoTable(["Timestamp", "Severity"], ["datetime", "int"], [["2026-12-22T20:50:46Z", 4]]);
  const rows = [...tables.map((_table, index) => [index, "QueryResult", "PrimaryResult", "id", ""]), [tables.length, "QueryStatus", "QueryStatus", "id", ""]];
  return { Tables: [...tables, status, kustoTable(listing.columns, listing.types, rows)] };
}
