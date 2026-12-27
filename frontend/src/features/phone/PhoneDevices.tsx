import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Search, SlidersHorizontal, Star } from "lucide-react";
import type { Device, DeviceMonitorSummary } from "../../api/client";
import { Modal } from "../../components/Modal";
import { SwatchSelect, type SwatchOption } from "../../components/SwatchSelect";
import type { DeviceHealth } from "../../utils/deviceHealth";
import { PhoneDeviceRow } from "./PhoneRow";
import { comparePhoneDevices } from "./phoneDevices";
import { openPhonePage } from "./phoneNavigation";
import "./phone.css";

const STEP = 50;

export type PhoneFilter = { label: string; value: string; options: SwatchOption[]; onChange: (value: string) => void };
export type PhoneChip = { label: string; count: number; on: boolean; onPick: () => void };

export function PhoneDevices({
  alert, chips, deviceDetails, deviceId, devices, favourite, filterCount, filters, groupLabelFor, healthFor, search, summaries, total,
  onClearFilters, onSearch, onToggleFavourite,
}: {
  alert: ReactNode;
  chips: PhoneChip[];
  deviceDetails: ReactNode;
  deviceId: number | null;
  devices: Device[];
  favourite: boolean;
  filterCount: number;
  filters: PhoneFilter[];
  groupLabelFor: (device: Device) => string | undefined;
  healthFor: (device: Device) => DeviceHealth;
  search: string;
  summaries: Map<number, DeviceMonitorSummary>;
  total: number;
  onClearFilters: () => void;
  onSearch: (value: string) => void;
  onToggleFavourite: (deviceId: number) => void;
}) {
  const [shown, setShown] = useState(STEP);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listScroll = useRef(0);

  useEffect(() => {
    if ((window.history.state as { phoneSearch?: boolean } | null)?.phoneSearch) searchRef.current?.focus();
  }, []);
  useLayoutEffect(() => {
    if (deviceId === null) window.scrollTo({ top: listScroll.current });
  }, [deviceId]);

  if (deviceId !== null) return (
    <section className="phone-page phone-details" aria-label="Device details">
      {alert}
      {deviceDetails ? (
        <>
          <button type="button" className="nm-btn nm-btn--secondary" onClick={() => onToggleFavourite(deviceId)}>
            <Star size={16} fill={favourite ? "currentColor" : "none"} aria-hidden="true" />{favourite ? "Remove from favourites" : "Add to favourites"}
          </button>
          <div className="details-panel inventory-device-sidebar"><div className="inventory-device-sidebar-body">{deviceDetails}</div></div>
        </>
      ) : total > 0 && <p className="phone-empty">This device is no longer here.</p>}
    </section>
  );

  const sorted = [...devices].sort(comparePhoneDevices(healthFor));
  return (
    <div className="phone-page">
      {alert}
      <div className="phone-find">
        <div className="nm-search">
          <Search size={18} className="nm-search-icon" aria-hidden="true" />
          <input ref={searchRef} type="search" className="nm-input" aria-label="Search devices" placeholder="Name or address" value={search}
            onChange={(event) => { onSearch(event.target.value); setShown(STEP); }} />
        </div>
        <button type="button" className="nm-btn nm-btn--icon" aria-label={filterCount ? `Filters, ${filterCount} on` : "Filters"} onClick={() => setFiltersOpen(true)}>
          <SlidersHorizontal size={18} aria-hidden="true" />
          {filterCount > 0 && <span className="nm-phone-filters-count" aria-hidden="true">{filterCount}</span>}
        </button>
      </div>
      <div className="phone-chips">
        {chips.map((chip) => (
          <button key={chip.label} type="button" className="mobile-section-tab" aria-pressed={chip.on} onClick={() => { chip.onPick(); setShown(STEP); }}>
            {chip.label} {chip.count}
          </button>
        ))}
      </div>
      {filterCount > 0 && (
        <div className="phone-filtered">
          <span>{sorted.length} of {total} devices</span>
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClearFilters}>Clear filters</button>
        </div>
      )}
      {sorted.length === 0 ? <p className="phone-empty">{total === 0 ? "No devices yet." : "No devices match."}</p> : (
        <div className="phone-card">
          {sorted.slice(0, shown).map((device) => (
            <PhoneDeviceRow key={device.id} device={device} group={groupLabelFor(device)} health={healthFor(device)} summary={summaries.get(device.id)}
              onOpen={() => { listScroll.current = window.scrollY; openPhonePage(`/inventory#device-${device.id}`); }} />
          ))}
        </div>
      )}
      {sorted.length > shown && <button type="button" className="nm-btn nm-btn--secondary phone-more" onClick={() => setShown((current) => current + STEP)}>Show more</button>}
      {filtersOpen && (
        <Modal title="Filters" titleIcon={<SlidersHorizontal size={18} aria-hidden="true" />} onCancel={() => setFiltersOpen(false)} modalClassName="phone-filters" bodyClassName="modal-form phone-filter-fields"
          footer={<>
            <button type="button" className="nm-btn" disabled={filterCount === 0} onClick={onClearFilters}>Clear</button>
            <button type="button" className="nm-btn nm-btn--primary" onClick={() => setFiltersOpen(false)}>{`Show ${sorted.length} device${sorted.length === 1 ? "" : "s"}`}</button>
          </>}>
            {filters.map((filter) => (
              <div key={filter.label}>
                <span aria-hidden="true">{filter.label}</span>
                <SwatchSelect ariaLabel={`Filter by ${filter.label.toLowerCase().replace("vlan", "VLAN")}`} value={filter.value} options={filter.options} onChange={(value) => { filter.onChange(value); setShown(STEP); }} />
              </div>
            ))}
        </Modal>
      )}
    </div>
  );
}
