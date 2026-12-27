import { presets, type PresetKey } from "./layoutPresets";
import { useMemo, useState } from "react";
import { Binary, Check, ChevronDown, Download, EyeOff, Eye, FileCode, FileText, HeartPulse, Image, Layers3, Link2, MapPin, Maximize, MonitorSmartphone, Network, Plus, Radar, Route, Search, Split } from "lucide-react";
import { IconWifi, IconWifiOff } from "@tabler/icons-react";
import type { Device, Site } from "../../api/client";
import type { GroupLayoutShape } from "../../utils/topology";
import { deviceLabel } from "../../utils/format";
import { MAX_DEVICES_PER_ROW, MIN_DEVICES_PER_ROW } from "../../utils/groupArrange";
import { ToolbarMenuItem, ToolbarPopover } from "../../components/ToolbarMenu";
import { useMediaQuery } from "../../hooks/useMediaQuery";

export type GroupDisplayPref = {
  nodeScalePercent: number;
  spacingScalePercent: number;
  maxDevicesPerRow: number;
  /** The user set Per row for this group, so Auto-arrange keeps it. */
  perRowChosen?: boolean;
  labelFontSize?: number;
  layoutShape?: GroupLayoutShape;
  maxRings?: number;
};

/** The Display menu's Group choice that applies to every visible group. */
export const ALL_GROUPS = "";

export const MIN_NODE_SCALE_PERCENT = 75;
export const MAX_NODE_SCALE_PERCENT = 180;
export const DEFAULT_NODE_SCALE_PERCENT = 125;
export const MIN_NODE_LABEL_FONT_SIZE = 10;
export const MAX_NODE_LABEL_FONT_SIZE = 28;

/**
 * Topology ribbon toolbar: site filter, status chips, and the Groups, Display,
 * Export and Add menus. Every layout-affecting change is delegated to the
 * orchestrator, which owns the cytoscape instance.
 */
function DeviceSearch({ devices, onLocate }: { devices: Device[]; onLocate: (deviceId: number) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return devices
      .filter((device) =>
        (device.display_name ?? "").toLowerCase().includes(needle)
        || (device.hostname ?? "").toLowerCase().includes(needle)
        || device.ip_address.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [devices, query]);

  function pick(deviceId: number) {
    onLocate(deviceId);
    setQuery("");
    setOpen(false);
  }

  return (
    <div className="topo-search">
      <button
        type="button"
        className={`nm-btn nm-btn--sm nm-btn--secondary topology-canvas-control${open ? " nm-btn--active" : ""}`}
        aria-expanded={open}
        aria-controls="topology-device-search"
        onClick={() => {
          setOpen((current) => !current);
          if (open) setQuery("");
        }}
      >
        <Search size={14} aria-hidden="true" />
        Find
      </button>
      {open && (
        <div className="topo-search-popover" id="topology-device-search">
          <div className="nm-search topo-search-field">
          <Search size={14} aria-hidden="true" className="nm-search-icon" />
          <input
            autoFocus
            className="nm-input"
            type="search"
            aria-label="Search devices on the map"
            placeholder="Name, hostname or IP…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && matches.length > 0) {
                event.preventDefault();
                pick(matches[0].id);
              }
              if (event.key === "Escape") {
                setQuery("");
                setOpen(false);
              }
            }}
          />
          </div>
          {matches.length > 0 && (
            <div className="topo-search-results">
              {matches.map((device) => (
                <button key={device.id} type="button" className="topo-search-result" onClick={() => pick(device.id)}>
                  <span className="topo-search-result-name">{deviceLabel(device).split("\n")[0]}</span>
                  <span className="topo-search-result-ip nm-ip">{device.ip_address}</span>
                </button>
              ))}
            </div>
          )}
          {query.trim() !== "" && matches.length === 0 && (
            <div className="topo-search-results">
              <span className="topo-search-empty">No matching devices</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const VIEW_ICONS = { hierarchy: Network, vlan: Split, location: MapPin, subnet: Binary, type: MonitorSmartphone, health: HeartPulse };

function ViewMenu({ view, boxCount, phoneLayout, onChoose }: {
  view: PresetKey;
  boxCount: (key: PresetKey) => number;
  phoneLayout: boolean;
  onChoose: (key: PresetKey) => void;
}) {
  const Icon = VIEW_ICONS[view];
  const phoneName = view === "type" ? "Type" : presets[view];
  return (
    <ToolbarPopover
      menu
      ariaLabel={`View: ${presets[view]}`}
      buttonClassName="nm-btn nm-btn--sm nm-btn--secondary topology-canvas-control topology-view-button"
      panelClassName="nm-menu-panel topology-view-menu"
      label={<><Icon size={14} aria-hidden="true" />{phoneLayout ? phoneName : `View: ${presets[view]}`}<ChevronDown size={12} aria-hidden="true" /></>}
    >
      {() => (Object.keys(presets) as PresetKey[]).map((key) => {
        const ItemIcon = VIEW_ICONS[key];
        const count = key === "hierarchy" ? 0 : boxCount(key);
        return (
          <ToolbarMenuItem key={key} icon={<ItemIcon size={15} aria-hidden="true" />} checked={key === view} onClick={() => onChoose(key)}>
            <span className="topology-view-name">{presets[key]}</span>
            <small>{key === "hierarchy" ? "Your own map" : `${count} box${count === 1 ? "" : "es"}`}</small>
            <span className="topology-view-check">{key === view && <Check size={15} aria-hidden="true" />}</span>
          </ToolbarMenuItem>
        );
      })}
    </ToolbarPopover>
  );
}

export function TopologyCanvasControls({
  devices,
  pathMode,
  onFit,
  onLocateDevice,
  onTogglePathMode,
  onOpenLayouts,
  view,
  viewBoxCount,
  onChooseView,
}: {
  devices: Device[];
  pathMode: boolean;
  view: PresetKey;
  viewBoxCount: (key: PresetKey) => number;
  onChooseView: (key: PresetKey) => void;
  onFit: () => void;
  onLocateDevice: (deviceId: number) => void;
  onTogglePathMode: () => void;
  onOpenLayouts: () => void;
}) {
  const phoneLayout = useMediaQuery("(max-width: 760px)");
  return (
    <div className="topology-canvas-controls" aria-label="Topology canvas tools">
      {!phoneLayout && (
        <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary topology-canvas-control" title="Fit the whole map on screen" onClick={onFit}>
          <Maximize size={14} aria-hidden="true" />
          Fit
        </button>
      )}
      <DeviceSearch devices={devices} onLocate={onLocateDevice} />
      <button
        type="button"
        className={`nm-btn nm-btn--sm nm-btn--secondary topology-canvas-control${pathMode ? " nm-btn--active" : ""}`}
        title="Highlight the link path between two devices"
        aria-pressed={pathMode}
        onClick={onTogglePathMode}
      >
        <Route size={14} aria-hidden="true" />
        Path
      </button>
      <button
        type="button"
        className="nm-btn nm-btn--sm nm-btn--secondary topology-canvas-control"
        onClick={onOpenLayouts}
      >
        <Layers3 size={14} aria-hidden="true" />
        Layouts
      </button>
      <ViewMenu view={view} boxCount={viewBoxCount} phoneLayout={phoneLayout} onChoose={onChooseView} />
    </div>
  );
}

export function TopologyToolbar({
  devices,
  sites,
  selectedSiteId,
  statusCounts,
  canWrite,
  canManageDiscovery,
  totalDeviceCount,
  showNodeIcons,
  showGroupZones,
  showNodeLabels,
  allGroupNames,
  visibleGroupNames,
  groupDeviceCounts,
  hiddenGroupNames,
  selectedGroupForDisplay,
  activeGroupDisplay,
  mixedGroupDisplay,
  displaySlidersAtDefault,
  groupZoneOpacityPercent,
  nodeLabelFontSize,
  edgeLabelFontSize,
  onSiteChange,
  onFit,
  onResetLayout,
  onExportPng,
  onExportSvg,
  onExportPdf,
  onShowNodeIconsChange,
  onShowGroupZonesChange,
  onShowNodeLabelsChange,
  onToggleGroupVisibility,
  onShowAllGroups,
  onHideAllGroups,
  onSelectGroupForDisplay,
  onSetGroupPref,
  onLayoutShapeChange,
  onAutoArrange,
  onResetGroup,
  onResetDisplaySliders,
  onSpacingChange,
  onMaxPerRowChange,
  onMaxRingsChange,
  onZoneOpacityChange,
  onEdgeLabelSizeChange,
  onAddDevice,
  onScan,
  onAddLink,
  linkMode,
  onToggleLinkMode,
}: {
  devices: Device[];
  sites: Site[];
  selectedSiteId: number | null;
  statusCounts: { online: number; offline: number };
  canWrite: boolean;
  canManageDiscovery: boolean;
  totalDeviceCount: number;
  showNodeIcons: boolean;
  showGroupZones: boolean;
  showNodeLabels: boolean;
  allGroupNames: string[];
  visibleGroupNames: string[];
  groupDeviceCounts: Map<string, number>;
  hiddenGroupNames: Set<string>;
  selectedGroupForDisplay: string;
  activeGroupDisplay: GroupDisplayPref;
  mixedGroupDisplay: Set<keyof GroupDisplayPref>;
  displaySlidersAtDefault: boolean;
  groupZoneOpacityPercent: number;
  nodeLabelFontSize: number;
  edgeLabelFontSize: number;
  onSiteChange: (siteId: number | null) => void;
  onFit: () => void;
  onResetLayout: () => void;
  onExportPng: () => void;
  onExportSvg: () => void;
  onExportPdf: () => void;
  onShowNodeIconsChange: (value: boolean) => void;
  onShowGroupZonesChange: (value: boolean) => void;
  onShowNodeLabelsChange: (value: boolean) => void;
  onToggleGroupVisibility: (groupName: string) => void;
  onShowAllGroups: () => void;
  onHideAllGroups: () => void;
  onSelectGroupForDisplay: (groupName: string) => void;
  onSetGroupPref: (patch: Partial<GroupDisplayPref>) => void;
  onLayoutShapeChange: (shape: GroupLayoutShape) => void;
  onAutoArrange: () => void;
  onResetGroup: () => void;
  onResetDisplaySliders: () => void;
  onSpacingChange: (spacingScalePercent: number) => void;
  onMaxPerRowChange: (maxDevicesPerRow: number) => void;
  onMaxRingsChange: (maxRings: number) => void;
  onZoneOpacityChange: (percent: number) => void;
  onEdgeLabelSizeChange: (size: number) => void;
  onAddDevice: () => void;
  onScan: () => void;
  onAddLink: () => void;
  linkMode: boolean;
  onToggleLinkMode: () => void;
}) {
  const phoneLayout = useMediaQuery("(max-width: 760px)");
  const chevron = <ChevronDown size={12} aria-hidden="true" />;
  const canLink = totalDeviceCount >= 2;
  const allGroupsSelected = selectedGroupForDisplay === ALL_GROUPS;
  const canLayOut = allGroupsSelected ? visibleGroupNames.length > 0 : visibleGroupNames.includes(selectedGroupForDisplay);
  const layoutShape = mixedGroupDisplay.has("layoutShape") ? "mixed" : activeGroupDisplay.layoutShape ?? "grid";
  const reading = (key: keyof GroupDisplayPref, value: string | number) => (mixedGroupDisplay.has(key) ? "Mixed" : value);

  return (
    <div className="topology-toolbar topology-toolbar--ribbon">
      <div className="topology-ribbon-identity">
        <span className="topology-ribbon-icon" aria-hidden="true"><Network size={18} /></span>
        <span>Network map</span>
        <span className="topology-ribbon-count">{devices.length}</span>
      </div>
      <select
        className="toolbar-select nm-select"
        aria-label="Filter by site"
        value={selectedSiteId ?? 0}
        onChange={(event) => {
          const id = Number(event.target.value);
          onSiteChange(id === 0 ? null : id);
        }}
      >
        <option value={0}>All Sites</option>
        {sites.map((site) => (
          <option key={site.id} value={site.id}>{site.display_name ?? site.name}</option>
        ))}
      </select>
      <span className="inv-stat-chip inv-stat-chip--green">
        <IconWifi size={13} className="inv-stat-chip-icon" />
        <strong className="inv-stat-chip-count">{statusCounts.online}</strong>
        <span className="inv-stat-chip-label">Online</span>
      </span>
      <span className={`inv-stat-chip ${statusCounts.offline > 0 ? "inv-stat-chip--red" : "inv-stat-chip--muted"}`}>
        <IconWifiOff size={13} className="inv-stat-chip-icon" />
        <strong className="inv-stat-chip-count">{statusCounts.offline}</strong>
        <span className="inv-stat-chip-label">Offline</span>
      </span>
      <span className="topology-ribbon-gap" />
      {phoneLayout && (
        <>
          <button type="button" className="nm-btn nm-btn--sm" onClick={onFit}>Fit</button>
          <button type="button" className="nm-btn nm-btn--sm" onClick={onResetLayout}>Reset view</button>
        </>
      )}
      <ToolbarPopover buttonClassName="nm-btn nm-btn--sm" panelClassName="toolbar-groups-panel" label={<>
        Groups
        {hiddenGroupNames.size > 0 && (
          <span className="toolbar-btn-badge">{hiddenGroupNames.size}<span className="topology-ribbon-label">&nbsp;hidden</span></span>
        )}
        {chevron}
      </>}>
        <div className="toolbar-groups-actions">
          <button type="button" className="nm-btn nm-btn--sm" onClick={onShowAllGroups}>
            Show all
          </button>
          <button type="button" className="nm-btn nm-btn--sm" onClick={onHideAllGroups}>
            Hide all
          </button>
        </div>
        <div className="toolbar-groups-list">
          {allGroupNames.map((groupName) => {
            const isHidden = hiddenGroupNames.has(groupName);
            const total = groupDeviceCounts.get(groupName) ?? 0;
            return (
              <button
                key={groupName}
                type="button"
                className={`toolbar-group-row${isHidden ? " toolbar-group-row--hidden" : ""}`}
                onClick={() => onToggleGroupVisibility(groupName)}
                title={isHidden ? "Click to show" : "Click to hide"}
              >
                <span className="toolbar-group-eye">
                  {isHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </span>
                <span className="toolbar-group-name">{groupName}</span>
                <span className="toolbar-group-count">{total}</span>
              </button>
            );
          })}
          {allGroupNames.length === 0 && (
            <p className="toolbar-groups-empty">No groups yet</p>
          )}
        </div>
      </ToolbarPopover>
      <ToolbarPopover buttonClassName="nm-btn nm-btn--sm" panelClassName="toolbar-display-panel" label={<>Display{chevron}</>}>
        {(close) => <div className="toolbar-display-body">
          {!phoneLayout && (
            <div className="toolbar-display-toggles">
              <label className="toolbar-toggle">
                <input type="checkbox" checked={showNodeIcons} onChange={(e) => onShowNodeIconsChange(e.target.checked)} />
                <span>Icons<small>Device symbols</small></span>
              </label>
              <label className="toolbar-toggle">
                <input type="checkbox" checked={showNodeLabels} onChange={(e) => onShowNodeLabelsChange(e.target.checked)} />
                <span>Text<small>Names under devices</small></span>
              </label>
              <label className="toolbar-toggle" title="Untick to place devices freely.">
                <input type="checkbox" checked={showGroupZones} onChange={(e) => onShowGroupZonesChange(e.target.checked)} />
                <span>Boxes<small>Group and VLAN boxes</small></span>
              </label>
            </div>
          )}
          <label>
            Group
            <select aria-label="Group" value={selectedGroupForDisplay} onChange={(e) => onSelectGroupForDisplay(e.target.value)}>
              {visibleGroupNames.length > 1 && <option value={ALL_GROUPS}>All groups</option>}
              {visibleGroupNames.map((groupName) => (
                <option key={`display-${groupName}`} value={groupName}>{groupName}</option>
              ))}
            </select>
          </label>
          <div className="toolbar-display-shape">
            {(["grid", "radial"] as GroupLayoutShape[]).map((shape) => (
              <button
                key={shape}
                type="button"
                className={`nm-btn nm-btn--sm${layoutShape === shape ? " nm-btn--active" : ""}`}
                onClick={() => onLayoutShapeChange(shape)}
              >
                {shape === "grid" ? "Grid" : "Radial"}
              </button>
            ))}
          </div>
          <div className="toolbar-display-actions">
            <button
              type="button"
              className="nm-btn nm-btn--sm"
              disabled={!canLayOut}
              title={allGroupsSelected ? "Reshape and place every group to suit the map, with linked groups close together" : "Lay out this group by its links, with its gateway at the top"}
              onClick={() => {
                onAutoArrange();
                if (phoneLayout && allGroupsSelected) close();
              }}
            >
              Auto-arrange
            </button>
            <button type="button" className="nm-btn nm-btn--sm" onClick={onResetGroup} disabled={!canLayOut}>
              {allGroupsSelected ? "Reset groups" : "Reset group"}
            </button>
          </div>
          <label>
            Node size <span>{reading("nodeScalePercent", `${activeGroupDisplay.nodeScalePercent}%`)}</span>
            <input type="range" min={MIN_NODE_SCALE_PERCENT} max={MAX_NODE_SCALE_PERCENT} step={5} value={activeGroupDisplay.nodeScalePercent}
              onChange={(e) => onSetGroupPref({ nodeScalePercent: Number(e.target.value) })} />
          </label>
          <label>
            Spacing <span>{reading("spacingScalePercent", `${activeGroupDisplay.spacingScalePercent}%`)}</span>
            <input type="range" min={80} max={220} step={10} value={activeGroupDisplay.spacingScalePercent}
              onChange={(e) => onSpacingChange(Number(e.target.value))} />
          </label>
          {layoutShape === "radial" && (
            <label>
              Rings <span>{reading("maxRings", activeGroupDisplay.maxRings ?? 1)}</span>
              <input type="range" min={1} max={5} step={1} value={activeGroupDisplay.maxRings ?? 1}
                onChange={(e) => onMaxRingsChange(Number(e.target.value))} />
            </label>
          )}
          {layoutShape !== "radial" && <label>
            Per row <span>{reading("maxDevicesPerRow", activeGroupDisplay.maxDevicesPerRow)}</span>
            <input type="range" min={MIN_DEVICES_PER_ROW} max={MAX_DEVICES_PER_ROW} step={1} value={activeGroupDisplay.maxDevicesPerRow}
              onChange={(e) => onMaxPerRowChange(Number(e.target.value))} />
          </label>}
          <label>
            Background <span>{groupZoneOpacityPercent}%</span>
            <input type="range" min={0} max={100} step={5} value={groupZoneOpacityPercent}
              onChange={(e) => onZoneOpacityChange(Number(e.target.value))} />
          </label>
          <label>
            Device labels <span>{reading("labelFontSize", `${activeGroupDisplay.labelFontSize ?? nodeLabelFontSize}px`)}</span>
            <input type="range" min={MIN_NODE_LABEL_FONT_SIZE} max={MAX_NODE_LABEL_FONT_SIZE} step={1} value={activeGroupDisplay.labelFontSize ?? nodeLabelFontSize}
              onChange={(e) => onSetGroupPref({ labelFontSize: Number(e.target.value) })} />
          </label>
          <label>
            Link labels <span>{edgeLabelFontSize}px</span>
            <input type="range" min={10} max={24} step={1} value={edgeLabelFontSize}
              onChange={(e) => onEdgeLabelSizeChange(Number(e.target.value))} />
          </label>
          <div className="toolbar-display-actions">
            <button
              type="button"
              className="nm-btn nm-btn--sm"
              disabled={displaySlidersAtDefault}
              onClick={onResetDisplaySliders}
              title="Return every slider to its default. Group positions and the Grid/Radial choice stay as they are."
            >
              Reset to defaults
            </button>
          </div>
          {!phoneLayout && (
            <div className="toolbar-display-actions">
              <button type="button" className="nm-btn nm-btn--sm" title="Clear the saved positions and lay the map out again" onClick={onResetLayout}>
                Reset view
              </button>
            </div>
          )}
        </div>}
      </ToolbarPopover>
      {canWrite && !phoneLayout && (
        <ToolbarPopover menu align="end" buttonClassName="nm-btn nm-btn--sm" panelClassName="nm-menu-panel" ariaLabel="Export"
          label={<><Download size={14} aria-hidden="true" /><span className="topology-ribbon-label">Export</span>{chevron}</>}>
          <ToolbarMenuItem icon={<Image size={14} aria-hidden="true" />} onClick={onExportPng}>PNG image</ToolbarMenuItem>
          <ToolbarMenuItem icon={<FileCode size={14} aria-hidden="true" />} onClick={onExportSvg}>SVG drawing</ToolbarMenuItem>
          <ToolbarMenuItem icon={<FileText size={14} aria-hidden="true" />} onClick={onExportPdf}>PDF document</ToolbarMenuItem>
        </ToolbarPopover>
      )}
      {canWrite && (
        <button
          type="button"
          className={`nm-btn nm-btn--sm${linkMode ? " nm-btn--active" : ""}`}
          disabled={!canLink}
          aria-label="Link mode"
          aria-pressed={linkMode}
          title="Click two devices to link them (L)"
          onClick={onToggleLinkMode}
        >
          <Link2 size={14} aria-hidden="true" />
          <span className="topology-ribbon-label">Link mode</span>
        </button>
      )}
      {canWrite && (
        <div className="nm-split">
          <button type="button" className="nm-btn nm-btn--sm nm-btn--primary" aria-label="Add device" onClick={onAddDevice}><Plus size={14} aria-hidden="true" />Device</button>
          {!phoneLayout && (
            <ToolbarPopover menu align="end" buttonClassName="nm-btn nm-btn--sm nm-btn--primary" panelClassName="nm-menu-panel" ariaLabel="More ways to add" label={<ChevronDown size={14} />}>
              <ToolbarMenuItem icon={<Link2 size={14} aria-hidden="true" />} disabled={!canLink} onClick={onAddLink}>Add a link</ToolbarMenuItem>
              {canManageDiscovery && <ToolbarMenuItem icon={<Radar size={14} aria-hidden="true" />} onClick={onScan}>Scan the network</ToolbarMenuItem>}
            </ToolbarPopover>
          )}
        </div>
      )}
      {canManageDiscovery && (phoneLayout || !canWrite) && <button type="button" className="nm-btn nm-btn--sm" onClick={onScan}>Scan</button>}
      {phoneLayout && canWrite && <button type="button" className="nm-btn nm-btn--sm" disabled={!canLink} aria-label="Add link" onClick={onAddLink}><Plus size={14} aria-hidden="true" />Link</button>}
    </div>
  );
}
