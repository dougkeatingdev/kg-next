import { useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useLocalRuntime,
  type ChatModelAdapter,
} from "@assistant-ui/react";
import {
  ArrowUp,
  ArrowUpRight,
  Building2,
  ChevronDown,
  MapPin,
  Square,
  UserRound,
  Waypoints,
} from "lucide-react";
import type { Answer, Citation } from "./model";

type ThreadProps = {
  ask: (question: string, signal: AbortSignal) => Promise<Answer>;
  suggestions: string[];
  onCitation: (citation: Citation) => void;
  useModel: boolean;
  viewLabel: string;
  onMode: () => void;
  draft?: { text: string };
  illustration: ReactNode;
};

const suggestionIcons = [Building2, MapPin, UserRound];
const statusLabels = {
  insufficient: "Insufficient evidence",
  ambiguous: "Clarification needed",
  partial: "Partial answer",
  conflict: "Conflicting evidence",
};

function AnswerBody({ result, onCitation }: { result: Answer } & Pick<ThreadProps, "onCitation">) {
  const citations = new Map(result.citations.map((c) => [c.id, c]));
  const sources = new Map<string, Citation>();
  for (const c of result.citations) {
    const key = JSON.stringify([c.source, c.revision]);
    if (!sources.has(key)) sources.set(key, c);
  }
  return (
    <>
      {result.status !== "answered" && <div className="message-status">{statusLabels[result.status]}</div>}
      <div className="message-text">
        {result.answer.split(/(\[\d+\])/g).map((part, index) => {
          const citation = index % 2 && citations.get(Number(part.slice(1, -1)));
          return citation ? (
            <button
              key={index}
              type="button"
              className="inline-citation"
              aria-label={`Source ${citation.id}, ${citation.source}`}
              title={citation.quote}
              onClick={() => onCitation(citation)}
            >
              {part}
            </button>
          ) : (
            part.replace(/ $/, "\u00a0")
          );
        })}
      </div>
      {sources.size > 0 && (
        <div className="message-sources">
          {Array.from(sources, ([key, c]) => (
            <button key={key} type="button" title={c.revision} onClick={() => onCitation(c)}>
              [{c.id}] {c.source}
            </button>
          ))}
        </div>
      )}
      {!!result.choices?.length && (
        <div className="message-choices">
          {result.choices.map((choice) => (
            <ThreadPrimitive.Suggestion key={choice} prompt={choice} send>
              {choice}
            </ThreadPrimitive.Suggestion>
          ))}
        </div>
      )}
    </>
  );
}

export function Thread({
  ask,
  suggestions,
  onCitation,
  useModel,
  viewLabel,
  onMode,
  draft,
  illustration,
}: ThreadProps) {
  const adapter = useMemo<ChatModelAdapter>(
    () => ({
      async run({ messages, abortSignal }) {
        const question = messages.at(-1)?.content.find((part) => part.type === "text")?.text ?? "";
        try {
          const result = await ask(question, abortSignal);
          abortSignal.throwIfAborted();
          return {
            content: [{ type: "text", text: result.answer }],
            metadata: { custom: { result, viewLabel } },
          };
        } catch (error) {
          if (abortSignal.aborted) throw error;
          const text =
            (error instanceof Error && error.message) || "Unable to query the graph. Please try again.";
          return { content: [{ type: "text", text }], metadata: { custom: { error: text } } };
        }
      },
    }),
    [ask, viewLabel],
  );
  const runtime = useLocalRuntime(adapter);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!draft) return;
    runtime.thread.composer.setText(draft.text);
    input.current?.focus();
  }, [draft, runtime]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="thread">
        <ThreadPrimitive.Viewport className="thread-viewport">
          <ThreadPrimitive.Empty>
            <div className="chat-welcome">
              {illustration}
              <h2>Ask your graph</h2>
              <p>Explore connections and trace answers back to their sources.</p>
              <div className="suggestions">
                {suggestions.slice(0, 3).map((prompt, i) => {
                  const Icon = suggestionIcons[i]!;
                  return (
                    <ThreadPrimitive.Suggestion key={prompt} prompt={prompt} send>
                      <Icon size={17} aria-hidden />
                      <span>{prompt}</span>
                      <ArrowUpRight size={16} aria-hidden />
                    </ThreadPrimitive.Suggestion>
                  );
                })}
              </div>
            </div>
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages>
            {({ message }) => {
              if (message.role === "user")
                return (
                  <MessagePrimitive.Root className="message user-message">
                    <div className="message-text">
                      <MessagePrimitive.Parts />
                    </div>
                  </MessagePrimitive.Root>
                );
              if (message.role !== "assistant") return null;
              const { result, error, viewLabel } = message.metadata.custom;
              return (
                <MessagePrimitive.Root className="message assistant-message" aria-live="polite">
                  {typeof viewLabel === "string" && <small>{viewLabel}</small>}
                  {result ? (
                    <AnswerBody result={result as Answer} onCitation={onCitation} />
                  ) : typeof error === "string" ? (
                    <div className="message-error" role="alert">
                      {error}
                    </div>
                  ) : message.status.type === "running" ? (
                    <div className="message-loading">Searching the graph…</div>
                  ) : (
                    <div className="message-status">Stopped</div>
                  )}
                </MessagePrimitive.Root>
              );
            }}
          </ThreadPrimitive.Messages>
        </ThreadPrimitive.Viewport>
        <ComposerPrimitive.Root className="chat-composer">
          <ComposerPrimitive.Input
            ref={input}
            className="composer-input"
            placeholder="Ask about your graph…"
            aria-label="Ask about your graph"
            maxLength={2000}
            submitMode="enter"
          />
          <div className="composer-actions">
            <button type="button" className="context-button" onClick={onMode}>
              <Waypoints size={16} aria-hidden />
              <span>{useModel ? "OpenRouter" : "Local graph"}</span>
              <ChevronDown size={14} aria-hidden />
            </button>
            <AuiIf condition={(s) => !s.thread.isRunning}>
              <ComposerPrimitive.Send className="send-button" aria-label="Send question">
                <ArrowUp size={18} aria-hidden />
              </ComposerPrimitive.Send>
            </AuiIf>
            <AuiIf condition={(s) => s.thread.isRunning}>
              <ComposerPrimitive.Cancel className="stop-button" aria-label="Stop answer">
                <Square size={14} fill="currentColor" aria-hidden />
              </ComposerPrimitive.Cancel>
            </AuiIf>
          </div>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
