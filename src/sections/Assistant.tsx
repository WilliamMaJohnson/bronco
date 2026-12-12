import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type Anthropic from "@anthropic-ai/sdk";
import { db } from "../db";
import { pretty, prettyTime } from "../dates";
import { ask, type Card, type Turn } from "../assistant";
import { runCommand, helpReply } from "../commands";
import { Badge, Icon } from "../ui";
import { Thumb } from "./Wardrobe";
import { itemLink, itemStore, storeList, storeName } from "../stores";
import type { Tab } from "../App";

const EXAMPLES = [
  "Create grocery order",
  "Add Chicago trip 5/17 to 5/22",
  "Add milk, eggs and bananas",
  "Remind me to call mom Sunday at 2",
];

export default function Assistant({
  go,
}: {
  go: (t: Tab, tripId?: number) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [live, setLive] = useState<Card[]>([]);
  const history = useRef<Anthropic.Beta.BetaMessageParam[]>([]);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const submit = async (prompt: string) => {
    prompt = prompt.trim();
    if (!prompt || busy) return;
    setBusy(true);
    setText("");
    setLive([]);
    inputRef.current?.blur();
    try {
      // Common requests are handled right here on the phone: free, instant, no API key.
      const local = await runCommand(prompt);
      if (local) {
        const { navigate, ...result } = local;
        setTurns((t) => [...t, { prompt, ...result }]);
        if (navigate) go(navigate);
        return;
      }
      // Anything else goes to Claude, but only if an API key is set up on the server.
      const { history: h, turn } = await ask(history.current, prompt, setLive);
      history.current = h.length > 60 ? [] : h; // keep requests small
      setTurns((t) => [...t, turn]);
    } catch (e) {
      const msg = (e as Error).message;
      const noAi =
        /not set up|ANTHROPIC_API_KEY|passcode|\(404\)|Failed to fetch|Load failed/i.test(
          msg,
        );
      setTurns((t) => [
        ...t,
        noAi
          ? { prompt, cards: [], reply: helpReply() }
          : { prompt, cards: live, reply: "", error: msg },
      ]);
    } finally {
      setBusy(false);
      setLive([]);
    }
  };

  const clear = () => {
    history.current = [];
    setTurns([]);
  };

  return (
    <section className="card assistant">
      <form
        className="ask-bar"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <span className="ask-spark" aria-hidden="true">
          ✦
        </span>
        <textarea
          ref={inputRef}
          rows={1}
          value={text}
          placeholder="What do you need?"
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit(text);
            }
          }}
          aria-label="Ask the assistant"
        />
        <button
          className="btn primary round"
          disabled={busy || !text.trim()}
          aria-label="Send"
        >
          <Icon name="send" size={18} />
        </button>
      </form>

      {turns.length === 0 && !busy && (
        <div className="chips">
          {EXAMPLES.map((ex) => (
            <button key={ex} className="chip" onClick={() => submit(ex)}>
              {ex}
            </button>
          ))}
        </div>
      )}

      {turns.map((t, i) => (
        <TurnView
          key={i}
          turn={t}
          go={go}
          onPick={i === turns.length - 1 && !busy ? submit : undefined}
        />
      ))}
      {busy && (
        <div className="turn">
          {live.map((c, i) => (
            <CardView key={i} card={c} go={go} />
          ))}
          <p className="thinking">
            <span />
            <span />
            <span />
          </p>
        </div>
      )}
      {turns.length > 0 && !busy && (
        <button className="link small" onClick={clear}>
          Start over
        </button>
      )}
    </section>
  );
}

function TurnView({
  turn,
  go,
  onPick,
}: {
  turn: Turn;
  go: (t: Tab, tripId?: number) => void;
  onPick?: (prompt: string) => void;
}) {
  return (
    <div className="turn">
      <p className="you">{turn.prompt}</p>
      {turn.cards.map((c, i) => (
        <CardView key={i} card={c} go={go} />
      ))}
      {turn.reply && <p className="reply">{turn.reply}</p>}
      {turn.error && <p className="error">{turn.error}</p>}
      {onPick && turn.options && turn.options.length > 0 && (
        <div className="chips">
          {turn.options.map((o) => (
            <button key={o} className="chip" onClick={() => onPick(o)}>
              {o.charAt(0).toUpperCase() + o.slice(1)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CardView({
  card,
  go,
}: {
  card: Card;
  go: (t: Tab, tripId?: number) => void;
}) {
  switch (card.kind) {
    case "trip":
      return (
        <button
          className="result tap"
          onClick={() => go("travel", card.tripId)}
        >
          <Badge sec="travel" icon="travel" />
          <span className="grow">
            <b className="block">Trip to {card.destination}</b>
            <small className="muted">
              {pretty(card.start)} – {pretty(card.end)} · added to your calendar
            </small>
          </span>
          <span className="chev">
            <Icon name="back" size={16} />
          </span>
        </button>
      );
    case "event":
      return (
        <button className="result tap" onClick={() => go("calendar")}>
          <Badge sec="calendar" icon="calendar" />
          <span className="grow">
            <b className="block">{card.title}</b>
            <small className="muted">
              {pretty(card.date, {
                weekday: "short",
                month: "short",
                day: "numeric",
              })}
              {card.time ? ` · ${prettyTime(card.time)}` : ""}
              {card.apple ? " · Apple Calendar" : ""}
            </small>
          </span>
        </button>
      );
    case "grocery":
      return (
        <button className="result tap" onClick={() => go("groceries")}>
          <Badge sec="groceries" icon="groceries" />
          <span className="grow">
            <b className="block">Added to groceries</b>
            <small className="muted">{card.added.join(", ")}</small>
          </span>
        </button>
      );
    case "chore":
      return (
        <button
          className="result tap"
          onClick={() => go(card.time ? "calendar" : "home")}
        >
          <Badge sec="home" icon="home" />
          <span className="grow">
            <b className="block">{card.title}</b>
            <small className="muted">
              Every {card.every > 1 ? `${card.every} ${card.unit}s` : card.unit}
              {card.date &&
                ` · first ${pretty(card.date, { weekday: "short", month: "short", day: "numeric" })}`}
              {card.time && ` at ${prettyTime(card.time)}`} · on your calendar
            </small>
          </span>
        </button>
      );
    case "weather":
      return (
        <p className="weather-chip">
          ☀︎ {card.place},{" "}
          {pretty(card.date, {
            weekday: "short",
            month: "short",
            day: "numeric",
          })}
          : {card.summary}
        </p>
      );
    case "outfit":
      return <OutfitCard card={card} />;
    case "order":
      return <OrderCard card={card} go={go} />;
  }
}

function OutfitCard({ card }: { card: Extract<Card, { kind: "outfit" }> }) {
  const items =
    useLiveQuery(
      () => db.clothes.bulkGet(card.itemIds),
      [card.itemIds.join(",")],
    ) ?? [];
  return (
    <div className="result column sec-wardrobe">
      <b>{card.title}</b>
      <div className="outfit-row">
        {items
          .filter((c) => !!c)
          .map((c) => (
            <Thumb key={c!.id} c={c!} />
          ))}
      </div>
      {card.reason && <small className="muted">{card.reason}</small>}
    </div>
  );
}

function OrderCard({
  card,
  go,
}: {
  card: Extract<Card, { kind: "order" }>;
  go: (t: Tab) => void;
}) {
  const [copied, setCopied] = useState(false);
  const known = useLiveQuery(() => db.grocery.toArray(), []) ?? [];
  const byName = new Map(known.map((g) => [g.name.toLowerCase(), g]));
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="result column sec-groceries">
      <span className="row-flat">
        <Badge sec="groceries" icon="groceries" />
        <span className="grow">
          <b className="block">Grocery order · {card.items.length} items</b>
          <small className="muted ellipsis2">{card.items.join(", ")}</small>
        </span>
      </span>
      {card.url ? (
        <a
          className="btn primary wide"
          href={card.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open cart on Instacart
        </a>
      ) : (
        <>
          <ul className="order-links">
            {card.items.map((i) => {
              const g = byName.get(i.toLowerCase()) ?? {
                name: i,
                category: "Other",
                onList: true,
                checked: false,
                staple: false,
                timesBought: 0,
              };
              const sid = itemStore(g, known);
              return (
                <li key={i}>
                  <span className="grow">{i}</span>
                  <a
                    href={itemLink(g, sid).url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {storeName(sid)}
                  </a>
                  {sid !== "instacart" && (
                    <a
                      href={`https://www.instacart.com/store/s?k=${encodeURIComponent(i)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Instacart
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
          <button
            className="btn primary wide"
            onClick={() => {
              try {
                sessionStorage.setItem("openWfOrder", "1");
              } catch {
                /* ignore */
              }
              go("groceries");
            }}
          >
            Order from{" "}
            {storeList(
              card.items.map((i) =>
                itemStore(
                  byName.get(i.toLowerCase()) ?? {
                    name: i,
                    category: "Other",
                    onList: true,
                    checked: false,
                    staple: false,
                    timesBought: 0,
                  },
                  known,
                ),
              ),
            )}
          </button>
          <button
            className="btn wide"
            onClick={() =>
              navigator.clipboard
                ?.writeText(card.items.join("\n"))
                .then(() => setCopied(true))
                .catch(() => {})
            }
          >
            {copied ? "Copied ✓" : "Copy list"}
          </button>
        </>
      )}
    </div>
  );
}
