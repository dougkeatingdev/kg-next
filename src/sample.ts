import { Graph } from "./graph";

type Publication = {
  id: string;
  revision: string;
  family: string;
  title: string;
  rows: [subject: string, predicate: string, value: { entity: string } | { scalar: string }, quote: string][];
};

const publications: Publication[] = [
  {
    id: "FD-26",
    revision: "2026-01-03",
    family: "Site registry",
    title: "Facility directory",
    rows: [
      [
        "Atlas Corp",
        "operator",
        { entity: "North Plant" },
        "Atlas Corp operates North Plant in Chicago, Illinois.",
      ],
      [
        "Birch Industries",
        "operator",
        { entity: "South Plant" },
        "South Plant is operated by Birch Industries.",
      ],
    ],
  },
  {
    id: "OR-26",
    revision: "2026-01-06",
    family: "Personnel",
    title: "Operations roster",
    rows: [
      ["Liam Carter", "employer", { entity: "Atlas Corp" }, "Liam Carter is an employee of Atlas Corp."],
      [
        "Liam Carter",
        "manager",
        { entity: "South Plant" },
        "Liam Carter oversees operations at South Plant.",
      ],
      [
        "Maya Chen",
        "employer",
        { entity: "Nova Systems" },
        "Maya Chen is a field engineer with Nova Systems.",
      ],
    ],
  },
  {
    id: "MS-104",
    revision: "2026-01-09",
    family: "Engineering",
    title: "Machine specifications",
    rows: [
      [
        "Machine M-104",
        "component",
        { entity: "Motor MX-2" },
        "The drive assembly of Machine M-104 contains Motor MX-2.",
      ],
      [
        "Machine M-104",
        "component",
        { entity: "Sensor S-12" },
        "Sensor S-12 is mounted inside the enclosure of Machine M-104.",
      ],
      ["Motor MX-2", "origin", { entity: "South Plant" }, "Motor MX-2 was manufactured at South Plant."],
      ["Machine M-104", "model", { scalar: "CNC-5000" }, "Machine M-104 is a CNC-5000."],
      [
        "Machine M-104",
        "serial_number",
        { scalar: "SN-88420-A" },
        "The serial number of Machine M-104 is SN-88420-A.",
      ],
    ],
  },
  {
    id: "MA-88",
    revision: "2026-02-11",
    family: "Contracts",
    title: "Maintenance agreement",
    rows: [
      [
        "Machine M-104",
        "maintainer",
        { entity: "Maya Chen" },
        "Maya Chen is the assigned maintenance engineer for Machine M-104.",
      ],
      [
        "Nova Systems",
        "supplier",
        { entity: "North Plant" },
        "Nova Systems supplies automation hardware to North Plant.",
      ],
      [
        "Controller C-8",
        "maintainer",
        { entity: "Maya Chen" },
        "Maya Chen is responsible for servicing Controller C-8.",
      ],
    ],
  },
  {
    id: "PE-07",
    revision: "2026-03-02",
    family: "Operations",
    title: "Plant equipment inventory",
    rows: [
      [
        "Machine M-104",
        "location",
        { entity: "North Plant" },
        "Machine M-104 is installed at North Plant on assembly line 4.",
      ],
      [
        "Sensor S-12",
        "signal",
        { entity: "Controller C-8" },
        "Sensor S-12 feeds temperature readings to Controller C-8.",
      ],
      ["Machine M-104", "status", { scalar: "Active" }, "Machine M-104 has status Active."],
    ],
  },
  {
    id: "AR-01",
    revision: "2026-03-25",
    family: "Asset register",
    title: "Asset ownership register",
    rows: [
      [
        "Machine M-104",
        "owner",
        { entity: "Atlas Corp" },
        "Atlas Corp holds title to Machine M-104 from January 1, 2026.",
      ],
    ],
  },
  {
    id: "AR-02",
    revision: "2026-06-18",
    family: "Asset register",
    title: "Q2 ownership amendment",
    rows: [
      [
        "Machine M-104",
        "owner",
        { entity: "Birch Industries" },
        "From April 1 through June 30, 2026, ownership of Machine M-104 transfers to Birch Industries.",
      ],
    ],
  },
];

const predicates = [
  ["owner", "entity", "one", "The organization that holds title to the equipment on the selected date."],
  ["location", "entity", "one", "The site where the equipment is installed."],
  ["employer", "entity", "one", "The organization that employs the person."],
  ["origin", "entity", "one", "The site where the component was manufactured."],
  ["maintainer", "entity", "set", "People assigned to service a piece of equipment."],
  ["component", "entity", "set", "Parts installed in a piece of equipment."],
  ["operator", "entity", "set", "Sites operated by the organization."],
  ["manager", "entity", "set", "Sites managed by the person."],
  ["supplier", "entity", "set", "Sites supplied by the organization."],
  ["signal", "entity", "set", "Equipment that receives signals from the component."],
  ["model", "string", "one", "The manufacturer’s model designation."],
  ["serial_number", "string", "one", "The serial number assigned to the individual unit."],
  ["status", "string", "one", "The operating status of the equipment."],
] as const;

export async function createSampleGraph(): Promise<Graph> {
  const graph = await Graph.open({
    graph: "sample",
    endpoint: "mem://",
    model: "offline",
    dimensions: 2,
    allowedScopes: ["public"],
    askScopes: ["public"],
  });
  try {
    let { k } = await graph.release({
      operation: "asset-catalog",
      base: 0,
      catalog: {
        mode: "fixed",
        predicates: predicates.map(([id, kind, cardinality, description]) => ({
          id,
          kind,
          cardinality,
          description,
        })),
      },
    });
    for (const { id, revision, family, title, rows } of publications) {
      let text = title;
      const claims = rows.map(([subject, predicate, value, quote]) => {
        const start = text.length + 1;
        text += "\n" + quote;
        return {
          subject,
          predicate,
          value,
          start,
          end: text.length,
          ...(id === "AR-02"
            ? { action: "replace", validFrom: "2026-04-01", validTo: "2026-07-01" }
            : { validFrom: "2026-01-01" }),
        };
      });
      const receipt = await graph.publish({
        operation: id,
        base: k,
        scope: "public",
        authority: 1,
        source: { id, revision, family, text },
        claims,
      });
      k = receipt.k;
    }
    return graph;
  } catch (error) {
    await graph.close();
    throw error;
  }
}
