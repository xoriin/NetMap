import { useMemo, useState } from "react";
import { Search, Tags } from "lucide-react";
import { ToolbarPopover } from "../../components/ToolbarMenu";

type Tagged = { tags?: string[] };
type TagSelection = {
  selected: string[];
  onChange: (next: string[]) => void;
};

export function matchesTags(row: Tagged, selected: string[]) {
  return !selected.length || !!row.tags?.some(tag => selected.includes(tag));
}

export function MonitoringTags({ tags }: Tagged) {
  if (!tags?.length) return null;
  const text = tags.join(", ");
  return <span className="mon-row-tags" title={text}><Tags size={12} aria-label="Tags" /> {text}</span>;
}

function TagChoices({ options, selected, onChange }: TagSelection & { options: string[] }) {
  const [query, setQuery] = useState("");
  const matches = options.filter(tag => tag.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <strong>Match any tag</strong>
      {options.length > 8 && (
        <div className="nm-search">
          <Search className="nm-search-icon" size={14} aria-hidden="true" />
          <input className="nm-input" aria-label="Find tags" placeholder="Find tags…" value={query}
            onChange={event => setQuery(event.target.value)} />
        </div>
      )}
      <div className="mon-tag-options">
        {matches.map(tag => (
          <label key={tag} className="checkbox-label">
            <input type="checkbox" checked={selected.includes(tag)}
              onChange={event => onChange(event.target.checked ? [...selected, tag] : selected.filter(value => value !== tag))} />
            <span>{tag}</span>
          </label>
        ))}
        {!matches.length && <span>No matching tags</span>}
      </div>
      {!!selected.length && <button type="button" className="nm-btn nm-btn--sm" onClick={() => onChange([])}>Clear tags</button>}
    </>
  );
}

export function TagFilter({ rows, selected, onChange }: TagSelection & { rows: Tagged[] }) {
  // Keep checked tags removable even if polling drops their last matching row.
  const options = useMemo(() => [...new Set([...selected, ...rows.flatMap(row => row.tags ?? [])])]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [rows, selected]);
  if (!options.length) return null;
  return (
    <ToolbarPopover className="mon-tag-filter" label={<>Tags{selected.length ? ` (${selected.length})` : ""}</>}
      buttonClassName={selected.length ? "nm-btn nm-btn--active" : "nm-btn"}>
      <TagChoices options={options} selected={selected} onChange={onChange} />
    </ToolbarPopover>
  );
}
