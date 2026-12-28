import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, sample } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { expandedForm } from "./support/form-replies.mjs";

async function call(api, id, given = {}) {
  const form = expandedForm(await operationHandlers.operation_form(api, { id }));
  const input = { ...given };
  for (const slot of form.slots) if (slot.required && !slot.server_owned && input[slot.key] === undefined) input[slot.key] = sample(slot.descriptor, slot.name);
  return operationHandlers.operation_call(api, { id, input }, signal);
}

const folder = { name: "item/Files/reports", lastModified: "Thu, 15 Jan 2026 10:00:00 GMT", owner: "owner one", group: "group one", permissions: "rwxr-x---", creationTime: "134393250875081036", expiryTime: "0" };
const file = { ...folder, name: "item/Files/reports/summary.json", permissions: "rw-r-----" };
const read = [
  { ...folder, isDirectory: true, eTag: "0x8DF440A3D158358", contentLength: 0 },
  { ...file, eTag: "0x8DF440A3D276468", contentLength: 65808 },
];
const pathList = { "path:workspaceGUID": guid(1), "query:recursive": false, "query:directory": "item/Files" };

test("a OneLake path listing is returned as records, whether the service writes its boolean and integer members as strings or as JSON values, and under either spelling of the entity tag", async (t) => {
  const answers = {
    strings: { paths: [{ ...folder, isDirectory: "true", etag: read[0].eTag, contentLength: "0" }, { ...file, etag: read[1].eTag, contentLength: "65808" }], ContinuationToken: null },
    values: { paths: [{ ...folder, isDirectory: true, etag: read[0].eTag, contentLength: 0 }, { ...file, etag: read[1].eTag, contentLength: 65808 }] },
    spec: { paths: read },
  };
  for (const [form, answer] of Object.entries(answers)) {
    const api = await corpusRuntime(t, async () => json(answer));
    const result = await call(api, "onelake/72", pathList);
    assert.equal(result.code, undefined, `${form}: ${JSON.stringify(result.diagnostic)}`);
    assert.equal(result.http_status, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(result.response.data.paths)), read, form);
    assert.deepEqual(result.items, { total: 2, returned: 2 });
  }
});

test("a string that is not the declared member's value is refused with the member named", async (t) => {
  for (const [member, value] of [["isDirectory", "yes"], ["isDirectory", "TRUE"], ["contentLength", "12.5"], ["contentLength", "0012"]]) {
    const api = await corpusRuntime(t, async () => json({ paths: [{ ...folder, [member]: value }] }));
    const result = await call(api, "onelake/72", pathList);
    assert.equal(result.code, "response_contract_violation", `${member} ${value}`);
    assert.equal(result.diagnostic.path, `response:paths[0].${member}`);
  }
});

function coercedMembers(members, prefix = []) {
  return (members ?? []).flatMap((member) => [
    ...(member.coercion === undefined ? [] : [{ path: [...prefix, ...member.name.split(".")], type: member.type }]),
    ...coercedMembers(member.members, [...prefix, ...member.name.split(".")]),
    ...coercedMembers(member.items?.members, [...prefix, ...member.name.split("."), "[]"]),
  ]);
}

function visit(value, path, change) {
  if (value === null || value === undefined) return [];
  const [head, ...rest] = path;
  if (head === "[]") return value.flatMap((element, index) => rest.length === 0 ? [change(value, index)] : visit(element, rest, change));
  if (rest.length === 0) return head in value ? [change(value, head)] : [];
  return visit(value[head], rest, change);
}

test("every response member the corpus declares as possibly written as a string is read in both forms through the real executor", async (t) => {
  const declared = liveOperations.flatMap((id) => contractOf(id).response.variants.filter((variant) => variant.status === 200).flatMap((variant) => coercedMembers(variant.members).map((member) => ({ id, ...member }))));
  assert.ok(declared.length >= 4, `${declared.length} members declare a coercion`);
  const state = { strings: false, members: [] };
  const service = fakeService();
  const api = await corpusRuntime(t, async (url, init) => {
    const reply = await service(url, init);
    const body = await reply.json();
    if (state.strings) for (const member of state.members) visit(body, member.path, (holder, key) => { holder[key] = String(holder[key]); });
    return json(body, reply.status);
  });
  const operations = new Set(declared.map((member) => member.id));
  for (const id of operations) {
    state.members = declared.filter((member) => member.id === id);
    const read = {};
    for (const strings of [false, true]) {
      state.strings = strings;
      const result = await call(api, id);
      assert.equal(result.code, undefined, `${id} ${strings ? "strings" : "values"}: ${JSON.stringify(result.diagnostic)}`);
      read[strings] = JSON.parse(JSON.stringify(result.response.data));
      for (const member of state.members) {
        const seen = visit(read[strings], member.path, (holder, key) => typeof holder[key]);
        assert.ok(seen.length >= 1, `${id} ${member.path.join(".")} is in the answer`);
        assert.deepEqual([...new Set(seen)], [member.type === "integer" ? "number" : "boolean"], `${id} ${member.path.join(".")}`);
      }
    }
    assert.deepEqual(read.true, read.false, id);
  }
  assert.ok(operations.size >= 3, `${operations.size} operations`);
});

const xmlAnswers = {
  "onelake/2": {
    body: `<?xml version="1.0" encoding="utf-8"?><BlockList><CommittedBlocks><Block><Name>QUFBQQ==</Name><Size>4194304</Size></Block><Block><Name>QUFBQg==</Name><Size>1024</Size></Block></CommittedBlocks><UncommittedBlocks><Block><Name>QUFBQw==</Name><Size>512</Size></Block></UncommittedBlocks></BlockList>`,
    data: { CommittedBlocks: [{ Name: "QUFBQQ==", Size: 4194304 }, { Name: "QUFBQg==", Size: 1024 }], UncommittedBlocks: [{ Name: "QUFBQw==", Size: 512 }] },
  },
  "onelake/12": {
    data: {
      SignedOid: guid(1), SignedTid: guid(2),
      SignedStart: "2026-01-15T10:00:00Z", SignedExpiry: "2026-01-16T10:00:00Z",
      SignedService: "b", SignedVersion: "2026-06-06",
    },
    withheld: ["response:Value"],
    body: `<?xml version="1.0" encoding="utf-8"?><UserDelegationKey><SignedOid>${guid(1)}</SignedOid><SignedTid>${guid(2)}</SignedTid><SignedStart>2026-01-15T10:00:00Z</SignedStart><SignedExpiry>2026-01-16T10:00:00Z</SignedExpiry><SignedService>b</SignedService><SignedVersion>2026-06-06</SignedVersion><Value>c3dlZXA=</Value></UserDelegationKey>`,
  },
  "onelake/73": {
    input: { "path:workspaceGUID": guid(1), "query:delimiter": "/" },
    body: `<?xml version="1.0" encoding="utf-8"?>
<EnumerationResults ServiceEndpoint="https://onelake.blob.fabric.microsoft.com/" ContainerName="workspace one">
  <Prefix>item/Files/audit/</Prefix>
  <Delimiter>/</Delimiter>
  <Blobs>
    <BlobPrefix>
      <Name>item/Files/audit/ingestion/</Name>
      <Properties><Creation-Time>Thu, 15 Jan 2026 10:00:00 GMT</Creation-Time><Content-Length>0</Content-Length></Properties>
    </BlobPrefix>
    <Blob>
      <Name Encoded="false">item/Files/audit/latest &amp; previous.json</Name>
      <Properties>
        <Creation-Time>Thu, 15 Jan 2026 10:00:00 GMT</Creation-Time>
        <Last-Modified>Thu, 15 Jan 2026 10:05:00 GMT</Last-Modified>
        <Etag>0x8DF440C28F2508C</Etag>
        <ResourceType>file</ResourceType>
        <Content-Length>65808</Content-Length>
        <Content-Type>application/octet-stream</Content-Type>
        <Content-Encoding />
        <Content-MD5 />
        <BlobType>BlockBlob</BlobType>
        <AccessTier>Hot</AccessTier>
        <AccessTierInferred>true</AccessTierInferred>
        <LeaseStatus>unlocked</LeaseStatus>
        <LeaseState>available</LeaseState>
        <ServerEncrypted>true</ServerEncrypted>
      </Properties>
      <Tags><TagSet><Tag><Key>project</Key><Value>alpha</Value></Tag></TagSet></Tags>
      <OrMetadata />
    </Blob>
  </Blobs>
  <NextMarker />
</EnumerationResults>`,
    data: {
      ServiceEndpoint: "https://onelake.blob.fabric.microsoft.com/",
      ContainerName: "workspace one",
      Delimiter: "/",
      Prefix: "item/Files/audit/",
      Blobs: {
        Blob: [{
          Name: { Encoded: false, content: "item/Files/audit/latest & previous.json" },
          Properties: {
            "Creation-Time": "Thu, 15 Jan 2026 10:00:00 GMT", "Last-Modified": "Thu, 15 Jan 2026 10:05:00 GMT", Etag: "0x8DF440C28F2508C", "Content-Length": 65808, "Content-Type": "application/octet-stream",
            "Content-Encoding": "", "Content-MD5": "", BlobType: "BlockBlob", LeaseStatus: "unlocked", LeaseState: "available", ServerEncrypted: true, AccessTier: "Hot", AccessTierInferred: true,
          },
          Tags: { TagSet: [{ Key: "project", Value: "alpha" }] },
        }],
        BlobPrefix: [{ Name: { content: "item/Files/audit/ingestion/" } }],
      },
      NextMarker: "",
    },
  },
  "onelake/83": {
    body: `<?xml version="1.0" encoding="utf-8"?>
<EnumerationResults ServiceEndpoint="https://onelake.blob.fabric.microsoft.com/">
  <Prefix>work</Prefix>
  <MaxResults>2</MaxResults>
  <Containers>
    <Container>
      <Name>workspace one</Name>
      <Properties>
        <Last-Modified>Thu, 15 Jan 2026 10:05:00 GMT</Last-Modified>
        <Etag>0x8DF440C28F2508C</Etag>
        <LeaseStatus>unlocked</LeaseStatus>
        <LeaseState>available</LeaseState>
        <HasImmutabilityPolicy>false</HasImmutabilityPolicy>
        <HasLegalHold>false</HasLegalHold>
      </Properties>
    </Container>
    <Container>
      <Name>workspace two</Name>
      <Properties><Last-Modified>Fri, 16 Jan 2026 08:00:00 GMT</Last-Modified></Properties>
    </Container>
  </Containers>
  <NextMarker>workspace three</NextMarker>
</EnumerationResults>`,
    data: {
      ServiceEndpoint: "https://onelake.blob.fabric.microsoft.com/",
      Prefix: "work",
      MaxResults: 2,
      Containers: [
        { Name: "workspace one", Properties: { "Last-Modified": "Thu, 15 Jan 2026 10:05:00 GMT", Etag: "0x8DF440C28F2508C", LeaseStatus: "unlocked", LeaseState: "available", HasImmutabilityPolicy: false, HasLegalHold: false } },
        { Name: "workspace two", Properties: { "Last-Modified": "Fri, 16 Jan 2026 08:00:00 GMT" } },
      ],
      NextMarker: "workspace three",
    },
  },
  "onelake/85": {
    input: { "path:workspaceGUID": guid(1) },
    body: `<?xml version="1.0" encoding="utf-8"?>
<EnumerationResults ServiceEndpoint="https://onelake.blob.fabric.microsoft.com/" ContainerName="workspace one">
  <Prefix>item/Files/</Prefix>
  <Blobs>
    <Blob>
      <Name Encoded="false">item/Files/a &amp; b.csv</Name>
      <Properties>
        <Creation-Time>Thu, 15 Jan 2026 10:00:00 GMT</Creation-Time>
        <Last-Modified>Thu, 15 Jan 2026 10:05:00 GMT</Last-Modified>
        <Etag>0x8DF440C28F2508C</Etag>
        <Content-Length>1024</Content-Length>
        <Content-Type>text/csv</Content-Type>
        <BlobType>BlockBlob</BlobType>
        <ServerEncrypted>true</ServerEncrypted>
      </Properties>
    </Blob>
    <Blob>
      <Name>item/Files/sub/c.json</Name>
      <Properties>
        <Last-Modified>Fri, 16 Jan 2026 08:00:00 GMT</Last-Modified>
        <Etag>0x8DF440C28F2508D</Etag>
      </Properties>
      <Tags><TagSet><Tag><Key>project</Key><Value>alpha</Value></Tag></TagSet></Tags>
    </Blob>
  </Blobs>
  <NextMarker />
</EnumerationResults>`,
    data: {
      ServiceEndpoint: "https://onelake.blob.fabric.microsoft.com/",
      ContainerName: "workspace one",
      Prefix: "item/Files/",
      Blobs: {
        Blob: [
          {
            Name: { Encoded: false, content: "item/Files/a & b.csv" },
            Properties: { "Creation-Time": "Thu, 15 Jan 2026 10:00:00 GMT", "Last-Modified": "Thu, 15 Jan 2026 10:05:00 GMT", Etag: "0x8DF440C28F2508C", "Content-Length": 1024, "Content-Type": "text/csv", BlobType: "BlockBlob", ServerEncrypted: true },
          },
          {
            Name: { content: "item/Files/sub/c.json" },
            Properties: { "Last-Modified": "Fri, 16 Jan 2026 08:00:00 GMT", Etag: "0x8DF440C28F2508D" },
            Tags: { TagSet: [{ Key: "project", Value: "alpha" }] },
          },
        ],
      },
      NextMarker: "",
    },
  },
};

test("every read whose answer is XML returns its records from a document in the service's layout: nested elements, attributes, element text and repeated or wrapped lists", async (t) => {
  const declared = liveOperations.filter((id) => contractOf(id).method !== "HEAD" && contractOf(id).response.variants.some((variant) => variant.wire_format === "xml"));
  assert.deepEqual(declared, Object.keys(xmlAnswers));
  for (const id of declared) {
    const answer = xmlAnswers[id];
    const api = await corpusRuntime(t, async () => new Response(answer.body, { status: 200, headers: { "content-type": "application/xml" } }));
    const result = await call(api, id, answer.input);
    assert.equal(result.code, undefined, `${id}: ${JSON.stringify(result.diagnostic)}`);
    const data = JSON.parse(JSON.stringify(result.response.data));
    assert.deepEqual(data, answer.data, id);
    if (answer.withheld) assert.deepEqual(result.response.credential_material_withheld, answer.withheld, id);
  }
});

test("a blob listing that holds only folders, or nothing, is returned with an empty list of blobs", async (t) => {
  for (const blobs of ["<Blobs><BlobPrefix><Name>item/Files/a/</Name></BlobPrefix></Blobs>", "<Blobs />"]) {
    const api = await corpusRuntime(t, async () => new Response(`<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://onelake.blob.fabric.microsoft.com/" ContainerName="workspace one"><Delimiter>/</Delimiter>${blobs}<NextMarker /></EnumerationResults>`, { status: 200, headers: { "content-type": "application/xml" } }));
    const result = await call(api, "onelake/73", xmlAnswers["onelake/73"].input);
    assert.equal(result.code, undefined, JSON.stringify(result.diagnostic));
    assert.deepEqual(JSON.parse(JSON.stringify(result.response.data.Blobs.Blob)), []);
  }
});

test("a container listing with no containers is returned with an empty list of containers", async (t) => {
  const api = await corpusRuntime(t, async () => new Response(`<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://onelake.blob.fabric.microsoft.com/"><Containers /><NextMarker /></EnumerationResults>`, { status: 200, headers: { "content-type": "application/xml" } }));
  const result = await call(api, "onelake/83");
  assert.equal(result.code, undefined, JSON.stringify(result.diagnostic));
  assert.deepEqual(JSON.parse(JSON.stringify(result.response.data.Containers)), []);
});

test("an object the XML answer describes without members is shown with its content, and never as empty when it has some", async (t) => {
  const container = (name, metadata) => `<Container><Name>${name}</Name><Properties><Last-Modified>Thu, 15 Jan 2026 10:00:00 GMT</Last-Modified></Properties>${metadata}</Container>`;
  const cases = [
    ["<Metadata><owner>Ann &amp; Bo</owner><stage>test</stage></Metadata>", { owner: "Ann & Bo", stage: "test" }],
    ["<Metadata><tag>a</tag><tag>b</tag><empty/><nested><deep>1</deep></nested></Metadata>", { tag: ["a", "b"], empty: "", nested: { deep: "1" } }],
    ["<Metadata Encrypted=\"true\" />", { Encrypted: "true" }],
    ["<Metadata>plain</Metadata>", "plain"],
    ["<Metadata />", {}],
    ["<Metadata>\n  </Metadata>", {}],
    ["", undefined],
  ];
  const body = `<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://onelake.blob.fabric.microsoft.com/"><Containers>${cases.map(([metadata], index) => container(`w${index}`, metadata)).join("")}</Containers></EnumerationResults>`;
  const api = await corpusRuntime(t, async () => new Response(body, { status: 200, headers: { "content-type": "application/xml" } }));
  const result = await call(api, "onelake/83", xmlAnswers["onelake/83"].input);
  assert.deepEqual(JSON.parse(JSON.stringify(result.response.data.Containers.map((entry) => entry.Metadata ?? null))), cases.map(([, shown]) => shown ?? null));
});
