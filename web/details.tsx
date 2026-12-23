import { ArrowLeft, ArrowRight, ArrowUpRight, FileText, Sparkles, Waypoints, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { factKey, objectName, relation, type Citation, type Fact, type network } from "./model";
import { kindOf, kinds, type Selection } from "./graph";
import { IconButton, Modal } from "./shared";

type Source = Fact["evidence"][number] | Citation;
export function Evidence({
  source,
  close,
  inspect,
}: {
  source: Source;
  close: () => void;
  inspect?: () => void;
}) {
  return (
    <Modal title="Source evidence" description="The exact passage supporting this statement." close={close}>
      <div className="evidence">
        <h3>
          <FileText size={17} />
          {source.source}
        </h3>
        <blockquote>{source.quote}</blockquote>
        <dl>
          <dt>Source revision</dt>
          <dd>{source.revision}</dd>
          <dt>Text offsets</dt>
          <dd>
            {source.start} – {source.end} (exclusive)
          </dd>
          <dt>Digest</dt>
          <dd className="digest">{source.digest}</dd>
        </dl>
      </div>
      {inspect && (
        <Button variant="outline" onClick={inspect}>
          <Waypoints />
          Inspect fact in graph
        </Button>
      )}
    </Modal>
  );
}

export function Details({
  selected,
  sample,
  facts,
  links,
  select,
  ask,
  showSource,
  showChat,
}: {
  selected: Selection;
  sample: boolean;
  facts: Fact[];
  select: (item?: Selection) => void;
  ask: (question: string) => void;
  showSource: (item: Source) => void;
  showChat: () => void;
  links: ReturnType<typeof network>["links"];
}) {
  const entity = typeof selected === "string" ? selected : undefined;
  const fact = typeof selected !== "string" ? selected : undefined;
  const related = facts.filter(
    (f) => f.subject === entity || ("entity" in f.value && f.value.entity === entity),
  );
  const { icon: Icon, color, label } = kinds[kindOf(entity ?? "", sample, links)];
  const groups = [
    { name: "Properties", rows: related.filter((f) => "scalar" in f.value) },
    { name: "Relationships", rows: related.filter((f) => "entity" in f.value) },
  ];
  return (
    <section className="details">
      <div className="panel-header">
        <h2>{entity ? "Entity details" : "Fact details"}</h2>
        <IconButton icon={Sparkles} label="Open graph assistant" onClick={showChat} />
        <IconButton icon={X} label="Close details" onClick={() => select()} />
      </div>
      <div className="detail-content">
        {entity && (
          <>
            <div className="entity-title">
              <span style={{ color, backgroundColor: color + "1a" }}>
                <Icon size={23} />
              </span>
              <div>
                <h2>{entity}</h2>
                <small>{sample ? label : "Entity"}</small>
              </div>
            </div>
            <Button className="ask-entity" variant="outline" onClick={() => ask("Find " + entity)}>
              <Sparkles />
              Ask about this entity
            </Button>
            {groups.map(
              (group) =>
                !!group.rows.length && (
                  <div key={group.name} className="detail-group">
                    <h3>
                      {group.name} <small>{group.rows.length}</small>
                    </h3>
                    {group.rows.map((f) => (
                      <button key={factKey(f)} onClick={() => select(f)}>
                        {f.subject === entity ? <ArrowRight /> : <ArrowLeft />}
                        <span>
                          <small>
                            {relation(f, sample)}
                            {f.disputed && " · disputed"}
                          </small>
                          {f.subject === entity ? objectName(f) : f.subject}
                        </span>
                        <ArrowUpRight />
                      </button>
                    ))}
                  </div>
                ),
            )}
          </>
        )}
        {fact && (
          <>
            <div className="triple">
              <button onClick={() => select(fact.subject)}>{fact.subject}</button>
              <span>
                <ArrowRight size={16} />
                {relation(fact, sample)}
              </span>
              {"entity" in fact.value ? (
                <button onClick={() => select(objectName(fact))}>{objectName(fact)}</button>
              ) : (
                <b>{objectName(fact)}</b>
              )}
            </div>
            {fact.disputed && <em>Disputed fact</em>}
            <dl>
              <dt>Predicate</dt>
              <dd>{fact.predicate}</dd>
              <dt>Scope</dt>
              <dd>{fact.scope}</dd>
              <dt>Visible from</dt>
              <dd>{new Date(fact.from).toISOString()}</dd>
              <dt>Until (exclusive)</dt>
              <dd>{new Date(fact.to).toISOString()}</dd>
              {Object.entries(fact.qualifiers).map(([key, value]) => (
                <div key={key} className="contents">
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <h3>Evidence</h3>
            {[...fact.evidence, ...(fact.identity?.links.flatMap((link) => link.evidence) ?? [])].map(
              (source, i) => (
                <button className="proof" key={i} onClick={() => showSource(source)}>
                  <h3>
                    <FileText size={16} />
                    {source.source}
                    <ArrowUpRight size={16} />
                  </h3>
                  <p>{source.quote}</p>
                </button>
              ),
            )}
          </>
        )}
      </div>
    </section>
  );
}
