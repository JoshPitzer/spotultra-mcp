import argumentNames from "../../../config/execution/arguments.json" with { type: "json" };
import codes from "../../../config/execution/codes.json" with { type: "json" };
import downloads from "../../../config/execution/downloads.json" with { type: "json" };
import files from "../../../config/execution/files.json" with { type: "json" };
import results from "../../../config/execution/results.json" with { type: "json" };
import references from "../../../config/execution/executor/references.json" with { type: "json" };

export const executorConfig = {
  arguments: {
    condition: argumentNames.condition,
    from_file: argumentNames.from_file,
    from_result: argumentNames.from_result,
    lro_operation_id: argumentNames.lro_operation_id,
    offset: argumentNames.offset,
    operation_sha256: argumentNames.operation_sha256,
    reference: argumentNames.reference,
    result: argumentNames.result,
    resume_token: argumentNames.resume_token,
    retry_confirmation: argumentNames.retry_confirmation,
    search: argumentNames.search,
    values: argumentNames.values,
    wait_for_completion: argumentNames.wait_for_completion,
    where: argumentNames.where,
  },
  codes: {
    api_response_invalid: codes.api_response_invalid,
    download_incomplete: codes.download_incomplete,
    executor_failure: codes.executor_failure,
    file_reference_invalid: codes.file_reference_invalid,
    file_too_large: codes.file_too_large,
    invalid_input: codes.invalid_input,
    operation_cancelled: codes.operation_cancelled,
    reference_invalid: codes.reference_invalid,
    result_unknown: codes.result_unknown,
    resume_token_unknown: codes.resume_token_unknown,
    timeout_or_cancelled: codes.timeout_or_cancelled,
  },
  downloads: {
    file_in_reply_max_bytes: downloads.file_in_reply_max_bytes,
    file_names: downloads.file_names,
    parsed_files: downloads.parsed_files,
    text_lines: downloads.text_lines,
    page_filename: downloads.page_filename,
    page_placeholder: downloads.page_placeholder,
    unreadable: downloads.unreadable,
    xml_filename: downloads.xml_filename,
  },
  files: {
    address: files.address,
    authentication_block_bytes: files.authentication_block_bytes,
    base64: files.base64,
    fill: files.fill,
    json_types: files.json_types,
    key: files.key,
    messages: files.messages,
    token_bytes: files.token_bytes,
    utf8: files.utf8,
    written: files.written,
  },
  results: {
    more: results.more,
    more_lines: results.more_lines,
    next_request: results.next_request,
    placeholders: results.placeholders,
    precondition: results.precondition,
    result_read: results.result_read,
    status_read: results.status_read,
    undeclared_body: results.undeclared_body,
  },
  references,
};
