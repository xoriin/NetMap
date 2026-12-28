import { placeLinkLabels, placeTitles, titleRects, type Rect } from "./overlayLayout";
import { presetGraph, presets, snapshotPreset, validPreset, type PresetKey } from "./layoutPresets";
import { useState, useEffect, useRef, useMemo, useCallback, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import "./topology.css";
import cytoscape, { type Core, type EdgeSingular, type EventObject } from "cytoscape";
import { Cloud, Network } from "lucide-react";
import {
  api,
  type Device, type Relationship, type RelationshipPayload, type DevicePayload,
  type DeviceLiveStatus, type TopologyGraph, type TopologyGroup, type Site,
  type DeviceSecurityEventSummary, type TopologyLayout, type TopologyDisplayPrefs, type DeviceIcon, type SnmpProfile,
} from "../../api/client";
import { useConfirm } from "../../components/ConfirmDialog";
import { useToast } from "../../components/Toast";
import { useIconPacks } from "../../providers/IconPackProvider";
import {
  groupId, buildDiagramLayout, centeredOffset,
  savedTopologyLayoutKey, readTopologyDisplayPrefs, writeTopologyDisplayPrefs,
  readSavedTopologyLayout, clearSavedTopologyLayout,
  writeSavedTopologyLayoutMeta,
  persistCurrentTopologyLayout, sanitizeTopologyLayoutPositions,
  type GroupLayoutShape,
} from "../../utils/topology";
import { compareGroupLabels } from "../../utils/sort";
import { formatLinkSpeed, deviceLabel, statusColor } from "../../utils/format";
import { isDeviceMonitoringPaused } from "../../utils/device";
import { deviceIconUrl, deviceIconPath, resolveDeviceIcon } from "../../icons";
import { MAX_DEVICES_PER_ROW, MIN_DEVICES_PER_ROW, arrangeTopologyGroups, groupsCollide, keepGroupsApart, placeReshapedGroup } from "../../utils/groupArrange";
import { scaleGroup, straightenRows, wrapRows } from "../../utils/groupRows";
import { CELL_X, CELL_Y, layoutGroupDevices } from "../../utils/groupTree";
import { relationshipVisualSourceNodeId, relationshipVisualTargetNodeId } from "../../utils/relationship";
import { DeviceForm } from "../devices/DeviceForm";
import { createDeviceWithReservationConfirmation } from "../devices/createDevice";
import { LinkSpeedSelect, RelationshipEditForm, RelationshipForm } from "./RelationshipForm";
import { DiscoveryModal } from "./DiscoveryModal";
import { LayoutsModal } from "./LayoutsModal";
import { MiniMap, type MiniMapExtent, type MiniMapNode } from "./MiniMap";
import { buildCytoscapeStylesheet, linkSpeedEdgeWidth } from "./cytoscapeStyles";
import { exportTopologyPng, exportTopologySvg, exportTopologyPdf } from "./topologyExport";
import { EntityList } from "./EntityList";
import {
  DEFAULT_NODE_SCALE_PERCENT,
  MAX_NODE_LABEL_FONT_SIZE,
  MAX_NODE_SCALE_PERCENT,
  MIN_NODE_LABEL_FONT_SIZE,
  MIN_NODE_SCALE_PERCENT,
  TopologyCanvasControls,
  ALL_GROUPS,
  TopologyToolbar,
  type GroupDisplayPref,
} from "./TopologyToolbar";
import { DetailsPanel } from "./DetailsPanel";
import { LinkQuickEdit } from "./LinkQuickEdit";
import { BulkUnlinkDialog } from "./BulkUnlinkDialog";
import { linksForSelection, restorePayload, type UnlinkScope } from "./bulkUnlink";
import { findExistingLink, quickLinkPayload, readLinkDefaults, resolveLinkEndpoint, saveLinkDefaults, type LinkDefaults, type LinkEndpoint } from "./linkMode";
import { useDeviceTypes } from "../../hooks/useDeviceTypes";
import { useTheme } from "../../providers/ThemeProvider";
import { topologyPalette } from "../../utils/topologyPalette";

const DEFAULT_EDGE_LABEL_FONT_SIZE = 15;
const DEFAULT_NODE_LABEL_FONT_SIZE = 13;
const DEFAULT_GROUP_ZONE_OPACITY_PERCENT = 10;
const isUnexpectedlyDown = (device: Device, status: string) => status === "offline" && device.expected_status !== "offline";
const spacingScaleOf = (display: { spacingScalePercent: number }) => Math.max(0.8, Math.min(2.2, display.spacingScalePercent / 100));
const DEFAULT_GROUP_DISPLAY = { nodeScalePercent: DEFAULT_NODE_SCALE_PERCENT, spacingScalePercent: 120, maxDevicesPerRow: 4 };
const BASE_DEVICE_ICON_SIZE = 38;

function wheelZoomFactor(event: WheelEvent): number {
  const scale = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.002;
  const exponent = Math.max(-1, Math.min(1, -event.deltaY * scale * (event.ctrlKey ? 10 : 1)));
  return 2 ** exponent;
}

type ScreenPoint = { x: number; y: number };
type QuickLinkState = { relationshipId: number; sourceLabel: string; targetLabel: string; x: number; y: number };

function tapScreenPoint(event: EventObject): ScreenPoint | null {
  const original = event.originalEvent as MouseEvent | undefined;
  return original && typeof original.clientX === "number" ? { x: original.clientX, y: original.clientY } : null;
}

export function TopologyWorkspace({
  accessToken,
  canViewSecurity,
  canWrite,
  canManageDiscovery,
  graph,
  onGraphChange,
  jumpTarget,
  livePingEnabled,
  onSelectedDeviceChange,
  theme,
  userId,
}: {
  accessToken: string | null;
  canViewSecurity: boolean;
  canWrite: boolean;
  canManageDiscovery: boolean;
  graph: TopologyGraph;
  onGraphChange: () => Promise<void>;
  jumpTarget: { deviceId: number; token: number } | null;
  livePingEnabled: boolean;
  onSelectedDeviceChange: (device: Device | null) => void;
  theme: "light" | "dark";
  userId: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const toast = useToast();
  const { darkStyle } = useTheme();
  const cyRef = useRef<Core | null>(null);
  const layoutPositionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const fitOnNextRenderRef = useRef(true);
  const skipPersistOnNextRenderRef = useRef(false);
  const knownGroupIdsRef = useRef<Set<string>>(new Set());
  const confirmAction = useConfirm();
  const { activeIconPackId, iconsRevision } = useIconPacks();
  const deviceTypesQuery = useDeviceTypes(accessToken);
  const deviceTypeOptions = deviceTypesQuery.options;
  const [selectedDeviceId, setSelectedDeviceId] = useState<number | null>(null);
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<number | null>(null);
  const [panelHoveredDeviceId, setPanelHoveredDeviceId] = useState<number | null>(null);
  const [canvasHoveredDeviceId, setCanvasHoveredDeviceId] = useState<number | null>(null);
  const [cloningDevice, setCloningDevice] = useState<Device | null>(null);
  const [showDeviceForm, setShowDeviceForm] = useState(false);
  const [showRelationshipForm, setShowRelationshipForm] = useState(false);
  const [showRelationshipEditForm, setShowRelationshipEditForm] = useState(false);
  const [showScanModal, setShowScanModal] = useState(false);
  const [showLayoutsModal, setShowLayoutsModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [topologyError, setTopologyError] = useState<string | null>(null);
  const [deviceSecuritySummary, setDeviceSecuritySummary] = useState<DeviceSecurityEventSummary | null>(null);
  const [deviceSecurityLoading, setDeviceSecurityLoading] = useState(false);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [savedLayouts, setSavedLayouts] = useState<TopologyLayout[]>([]);
  const [groups, setGroups] = useState<TopologyGroup[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [snmpProfiles, setSnmpProfiles] = useState<SnmpProfile[]>([]);
  const [selectedSiteId, setSelectedSiteId] = useState<number | null>(null);
  const [activeSavedLayoutId, setActiveSavedLayoutId] = useState<number | null>(null);
  const [liveStatuses, setLiveStatuses] = useState<DeviceLiveStatus[]>([]);
  const [hiddenGroupNames, setHiddenGroupNames] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(`netmap.topology-hidden-groups.${userId}`);
      return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
    } catch { return new Set(); }
  });
  const [groupZoneOpacityPercent, setGroupZoneOpacityPercent] = useState<number>(() => {
    try { return readTopologyDisplayPrefs(userId).groupZoneOpacityPercent ?? DEFAULT_GROUP_ZONE_OPACITY_PERCENT; } catch { return DEFAULT_GROUP_ZONE_OPACITY_PERCENT; }
  });
  const [edgeLabelFontSize, setEdgeLabelFontSize] = useState<number>(() => {
    try { return Number(localStorage.getItem(`netmap.edge-label-size.${userId}`)) || DEFAULT_EDGE_LABEL_FONT_SIZE; } catch { return DEFAULT_EDGE_LABEL_FONT_SIZE; }
  });
  const [nodeLabelFontSize, setNodeLabelFontSize] = useState<number>(() => {
    try {
      const prefs = readTopologyDisplayPrefs(userId);
      return prefs.nodeLabelFontSize ?? (Number(localStorage.getItem(`netmap.node-label-size.${userId}`)) || DEFAULT_NODE_LABEL_FONT_SIZE);
    } catch { return DEFAULT_NODE_LABEL_FONT_SIZE; }
  });
  const [showGroupZoneBorders, setShowGroupZoneBorders] = useState<boolean>(() => {
    try { return readTopologyDisplayPrefs(userId).showGroupZoneBorders ?? true; } catch { return true; }
  });
  const [showGroupZones, setShowGroupZones] = useState<boolean>(() => {
    try { return readTopologyDisplayPrefs(userId).showGroupZones ?? true; } catch { return true; }
  });
  const [showNodeIcons, setShowNodeIcons] = useState<boolean>(() => {
    try { return readTopologyDisplayPrefs(userId).showNodeIcons ?? true; } catch { return true; }
  });
  const [showNodeLabels, setShowNodeLabels] = useState<boolean>(() => {
    try { return readTopologyDisplayPrefs(userId).showNodeLabels ?? true; } catch { return true; }
  });
  const [preset, setPreset] = useState(() => validPreset(readTopologyDisplayPrefs(userId).preset));
  const [chosenDisplayGroup, setChosenDisplayGroup] = useState(ALL_GROUPS);
  const [groupDisplayPrefs, setGroupDisplayPrefs] = useState<Record<string, GroupDisplayPref>>({});
  const [overlayNodes, setOverlayNodes] = useState<
    Array<{ id: number; x: number; y: number; lines: string[]; color: string; icon: DeviceIcon; size: number; labelFontSize: number; status: string; down: boolean }>
  >([]);
  const [overlayGroups, setOverlayGroups] = useState<
    Array<{ id: string; label: string; x: number; y: number; width: number; above: boolean; online: number; down: number; kind: "network" | "cloud"; provider: string | null }>
  >([]);
  const [overlayLinks, setOverlayLinks] = useState<
    Array<{ id: number; x: number; y: number; label: string; speed: string | null }>
  >([]);
  const [flashDeviceId, setFlashDeviceId] = useState<number | null>(null);
  const [recentlyChangedIds, setRecentlyChangedIds] = useState<Set<number>>(new Set());
  const prevLiveStatusRef = useRef<Map<number, string>>(new Map());
  const [pathMode, setPathMode] = useState(false);
  const [pathStartId, setPathStartId] = useState<number | null>(null);
  const [pathNodeIds, setPathNodeIds] = useState<Set<number> | null>(null);
  const pathElementIdsRef = useRef<string[]>([]);
  const [linkMode, setLinkMode] = useState(false);
  const [linkSource, setLinkSource] = useState<LinkEndpoint | null>(null);
  const [linkDefaults, setLinkDefaults] = useState<LinkDefaults>(() => readLinkDefaults(userId));
  const [linkMessage, setLinkMessage] = useState<string | null>(null);
  const [quickLink, setQuickLink] = useState<QuickLinkState | null>(null);
  const linkPendingRef = useRef<Promise<void>>(Promise.resolve());
  const relationshipsRef = useRef<Relationship[]>([]);
  const zoneLinkTapRef = useRef<((group: string, point: ScreenPoint | null) => void) | null>(null);
  const linkKeyRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const [bulkSelectedIds, setBulkSelectedIds] = useState<number[]>([]);
  const [bulkGroupChoice, setBulkGroupChoice] = useState("");
  const [bulkSiteChoice, setBulkSiteChoice] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const [unlinkBusy, setUnlinkBusy] = useState(false);
  const [removedLinks, setRemovedLinks] = useState<Relationship[] | null>(null);
  const [arrangeUndo, setArrangeUndo] = useState<{ positions: Record<string, { x: number; y: number }>; zoom: number; pan: { x: number; y: number }; groupPrefs: Record<string, GroupDisplayPref>; view?: { preset: typeof preset; hiddenGroupNames: Set<string>; chosenDisplayGroup: string; showGroupZones: boolean }; change?: { key: string; label: string } } | null>(null);
  const [minimapNodes, setMinimapNodes] = useState<MiniMapNode[]>([]);
  const [minimapExtent, setMinimapExtent] = useState<MiniMapExtent | null>(null);
  const deviceTapRef = useRef<(deviceId: number, point: ScreenPoint | null) => void>(() => {});
  const backgroundTapRef = useRef<() => void>(() => {});
  const refreshOverlayNodesRef = useRef<() => void>(() => {});
  // Pending animation frame for an overlay refresh requested by Cytoscape
  // pan/zoom/render events, so a busy frame recomputes overlays only once.
  const overlayRefreshFrameRef = useRef(0);
  const serverSaveLayoutRef = useRef<(positions: Record<string, { x: number; y: number }>, immediate?: boolean) => void>(() => {});
  const layoutSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutInitialLoadDoneRef = useRef(false);
  const setGroupForDisplayRef = useRef<(group: string) => void>(() => {});
  const userIdRef = useRef(userId);
  const previousShowDeviceFormRef = useRef(false);
  const pendingDevicePatchesRef = useRef<Record<number, Partial<Device>>>({});
  const pendingRelationshipPatchesRef = useRef<Record<number, Partial<Relationship>>>({});
  const correlationWindowHours = 24;
  const [liveGraph, setLiveGraph] = useState<TopologyGraph>(graph);
  relationshipsRef.current = liveGraph.relationships;
  const bulkTouchingCount = bulkSelectedIds.length >= 2 ? linksForSelection(liveGraph.relationships, bulkSelectedIds, "touching").length : 0;
  const [cyZoom, setCyZoom] = useState(1);

  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

// Keep these callbacks fresh with the latest state every render
  setGroupForDisplayRef.current = (group: string) => {
    setChosenDisplayGroup(group);
  };

  function clearPathHighlight() {
    cyRef.current?.elements().removeClass("path-highlight path-dim");
    pathElementIdsRef.current = [];
    setPathNodeIds(null);
    setPathStartId(null);
  }

  function handlePathClick(deviceId: number) {
    const cy = cyRef.current;
    if (!cy) return;
    if (pathStartId === null || pathStartId === deviceId) {
      clearPathHighlight();
      setPathStartId(deviceId);
      setPathNodeIds(new Set([deviceId]));
      return;
    }
    cy.elements().removeClass("path-highlight path-dim");
    // Pathfinding walks drawn links AND zone membership: many maps link the
    // VLAN/group zone (not each device) to the switch, so a device's only
    // route is device → its zone → onward links. Cytoscape's dijkstra only
    // follows edges, so we BFS over an adjacency that adds a virtual hop
    // between every device and its parent zone.
    const adjacency = new Map<string, { node: string; edge: string | null }[]>();
    const addHop = (a: string, b: string, edge: string | null) => {
      if (!adjacency.has(a)) adjacency.set(a, []);
      if (!adjacency.has(b)) adjacency.set(b, []);
      adjacency.get(a)!.push({ node: b, edge });
      adjacency.get(b)!.push({ node: a, edge });
    };
    cy.edges().forEach((edge) => addHop(edge.source().id(), edge.target().id(), edge.id()));
    cy.nodes(".device").forEach((node) => {
      const parent = node.parent();
      if (parent.length > 0) addHop(node.id(), parent.first().id(), null);
    });

    const startNodeId = `device-${pathStartId}`;
    const targetNodeId = `device-${deviceId}`;
    const previousHop = new Map<string, { node: string; edge: string | null }>();
    const visited = new Set([startNodeId]);
    const queue = [startNodeId];
    while (queue.length > 0 && !visited.has(targetNodeId)) {
      const current = queue.shift() as string;
      for (const next of adjacency.get(current) ?? []) {
        if (visited.has(next.node)) continue;
        visited.add(next.node);
        previousHop.set(next.node, { node: current, edge: next.edge });
        queue.push(next.node);
      }
    }
    if (!visited.has(targetNodeId)) {
      toast.error("No linked path between these devices");
      pathElementIdsRef.current = [];
      setPathStartId(null);
      setPathNodeIds(null);
      return;
    }
    const elementIds: string[] = [targetNodeId];
    let cursor = targetNodeId;
    while (cursor !== startNodeId) {
      const hop = previousHop.get(cursor) as { node: string; edge: string | null };
      if (hop.edge !== null) elementIds.push(hop.edge);
      elementIds.push(hop.node);
      cursor = hop.node;
    }
    let pathElements = cy.collection();
    for (const elementId of elementIds) {
      pathElements = pathElements.union(cy.$id(elementId));
    }
    pathElements.addClass("path-highlight");
    cy.elements("node.device, edge").not(pathElements).addClass("path-dim");
    pathElementIdsRef.current = elementIds;
    const ids = new Set<number>();
    for (const elementId of elementIds) {
      const match = elementId.match(/^device-(\d+)$/);
      if (match) ids.add(Number(match[1]));
    }
    setPathNodeIds(ids);
    setPathStartId(null);
  }

  function togglePathMode() {
    if (pathMode) clearPathHighlight();
    else if (linkMode) toggleLinkMode(false);
    setPathMode(!pathMode);
  }

  function toggleLinkMode(next = !linkMode) {
    if (next && pathMode) {
      clearPathHighlight();
      setPathMode(false);
    }
    if (next) {
      setSelectedDeviceId(null);
      setSelectedRelationshipId(null);
    }
    setLinkMode(next);
    setLinkSource(null);
    setLinkMessage(null);
    setQuickLink(null);
  }

  function changeLinkDefaults(change: Partial<LinkDefaults>) {
    const next = { ...linkDefaults, ...change };
    setLinkDefaults(next);
    saveLinkDefaults(userId, next);
  }

  async function updateQuickLink(payload: Partial<RelationshipPayload>) {
    if (!accessToken || !quickLink) return;
    if ("link_speed_mbps" in payload) changeLinkDefaults({ speed: payload.link_speed_mbps ?? null });
    if (payload.relationship_type) changeLinkDefaults({ type: payload.relationship_type });
    setTopologyError(null);
    try {
      const updated = await api.updateRelationship(accessToken, quickLink.relationshipId, payload);
      setLiveGraph((current) => ({
        ...current,
        relationships: current.relationships.map((relationship) => (relationship.id === updated.id ? updated : relationship)),
      }));
      void onGraphChange();
    } catch (err) {
      setTopologyError(err instanceof Error ? err.message : "Unable to save relationship");
    }
  }

  async function undoQuickLink() {
    if (!accessToken || !quickLink) return;
    const relationshipId = quickLink.relationshipId;
    setTopologyError(null);
    try {
      await api.deleteRelationship(accessToken, relationshipId);
      setLiveGraph((current) => ({
        ...current,
        relationships: current.relationships.filter((relationship) => relationship.id !== relationshipId),
      }));
      setQuickLink(null);
      setLinkMessage("Link removed — click two devices to try again");
      void onGraphChange();
    } catch (err) {
      setTopologyError(err instanceof Error ? err.message : "Unable to delete relationship");
    }
  }

  function openQuickLinkEditor() {
    if (!quickLink) return;
    setSelectedRelationshipId(quickLink.relationshipId);
    setSelectedDeviceId(null);
    setQuickLink(null);
    setShowRelationshipEditForm(true);
  }

  function nodeScreenPoint(deviceId: number): ScreenPoint {
    const rect = containerRef.current?.getBoundingClientRect();
    const position = cyRef.current?.$id(`device-${deviceId}`).renderedPosition();
    return rect && position ? { x: rect.left + position.x, y: rect.top + position.y } : { x: 0, y: 0 };
  }

  function flashRelationship(relationshipId: number) {
    const edge = cyRef.current?.$id(`relationship-${relationshipId}`);
    edge?.addClass("link-flash");
    window.setTimeout(() => edge?.removeClass("link-flash"), 1400);
  }

  async function handleLinkTap(endpoint: string, point: ScreenPoint | null) {
    if (!accessToken) return;
    setQuickLink(null);
    setLinkMessage(null);
    const target = resolveLinkEndpoint(endpoint, liveGraph.devices);
    if (!target) return;
    if (!linkSource) {
      setLinkSource(target);
      return;
    }
    const source = linkSource;
    setLinkSource(null);
    if (source.deviceId === target.deviceId) return;
    const token = accessToken;
    const defaults = linkDefaults;
    const run = linkPendingRef.current.then(async () => {
      const existing = findExistingLink(relationshipsRef.current, source.deviceId, target.deviceId);
      if (existing) {
        flashRelationship(existing.id);
        setLinkMessage(`${source.label} and ${target.label} are already linked`);
        return;
      }
      setTopologyError(null);
      try {
        const created = await api.createRelationship(token, quickLinkPayload(source, target, defaults));
        relationshipsRef.current = [...relationshipsRef.current, created];
        setLiveGraph((current) => ({ ...current, relationships: [...current.relationships, created] }));
        const at = point ?? nodeScreenPoint(target.deviceId);
        setQuickLink({ relationshipId: created.id, sourceLabel: source.label, targetLabel: target.label, x: at.x, y: at.y });
        void onGraphChange();
      } catch (err) {
        setTopologyError(err instanceof Error ? err.message : "Unable to save relationship");
      }
    });
    linkPendingRef.current = run;
    await run;
  }

  function locateDevice(deviceId: number) {
    const cy = cyRef.current;
    if (!cy) return;
    const node = cy.$id(`device-${deviceId}`);
    if (node.length === 0) {
      toast.error("That device is hidden by the current filters");
      return;
    }
    cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), 1.4) }, { duration: 350 });
    setFlashDeviceId(deviceId);
    window.setTimeout(() => setFlashDeviceId((current) => (current === deviceId ? null : current)), 2600);
  }

  function centerCanvasOn(modelX: number, modelY: number) {
    const cy = cyRef.current;
    if (!cy) return;
    const zoom = cy.zoom();
    cy.animate(
      { pan: { x: cy.width() / 2 - modelX * zoom, y: cy.height() / 2 - modelY * zoom } },
      { duration: 200 },
    );
  }

  function clearBulkSelection() {
    cyRef.current?.$("node.device:selected").unselect();
    setBulkSelectedIds([]);
    setBulkGroupChoice("");
    setBulkSiteChoice("");
  }

  function previewUnlink(scope: UnlinkScope | null) {
    const cy = cyRef.current;
    if (!cy) return;
    cy.edges(".unlink-preview").removeClass("unlink-preview");
    if (!scope) return;
    for (const relationship of linksForSelection(relationshipsRef.current, bulkSelectedIds, scope)) {
      cy.getElementById(`relationship-${relationship.id}`).addClass("unlink-preview");
    }
  }

  function openUnlink() {
    setRemovedLinks(null);
    setUnlinkOpen(true);
    previewUnlink(linksForSelection(relationshipsRef.current, bulkSelectedIds, "between").length > 0 ? "between" : "touching");
  }

  function closeUnlink() {
    previewUnlink(null);
    setUnlinkOpen(false);
  }

  async function confirmUnlink(scope: UnlinkScope) {
    if (!accessToken) return;
    const ids = linksForSelection(relationshipsRef.current, bulkSelectedIds, scope).map((r) => r.id);
    if (ids.length === 0) return;
    setUnlinkBusy(true);
    try {
      const result = await api.bulkDeleteRelationships(accessToken, ids);
      const gone = new Set(result.deleted.map((r) => r.id));
      relationshipsRef.current = relationshipsRef.current.filter((r) => !gone.has(r.id));
      setLiveGraph((current) => ({ ...current, relationships: current.relationships.filter((r) => !gone.has(r.id)) }));
      if (selectedRelationshipId !== null && gone.has(selectedRelationshipId)) setSelectedRelationshipId(null);
      previewUnlink(null);
      setUnlinkOpen(false);
      clearBulkSelection();
      setRemovedLinks(result.deleted);
      void onGraphChange();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to remove links");
    } finally {
      setUnlinkBusy(false);
    }
  }

  async function undoUnlink() {
    if (!accessToken || !removedLinks) return;
    const toRestore = removedLinks;
    setRemovedLinks(null);
    const results = await Promise.allSettled(toRestore.map((r) => api.createRelationship(accessToken, restorePayload(r))));
    const restored = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    relationshipsRef.current = [...relationshipsRef.current, ...restored];
    setLiveGraph((current) => ({ ...current, relationships: [...current.relationships, ...restored] }));
    if (restored.length < toRestore.length) {
      toast.error(`Restored ${restored.length} of ${toRestore.length} links`);
    }
    void onGraphChange();
  }

  async function applyBulkAssignment() {
    if (!accessToken || bulkSelectedIds.length < 2) return;
    const payload: { device_ids: number[]; topology_group_id?: number; site_id?: number } = {
      device_ids: bulkSelectedIds,
    };
    if (bulkGroupChoice) payload.topology_group_id = Number(bulkGroupChoice);
    if (bulkSiteChoice) payload.site_id = Number(bulkSiteChoice);
    if (payload.topology_group_id === undefined && payload.site_id === undefined) return;
    setBulkBusy(true);
    try {
      const result = await api.bulkUpdateDeviceGroup(accessToken, payload);
      toast.success(`Updated ${result.updated} device${result.updated !== 1 ? "s" : ""}`);
      clearBulkSelection();
      await onGraphChange();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk update failed");
    } finally {
      setBulkBusy(false);
    }
  }

  deviceTapRef.current = (deviceId: number, point: ScreenPoint | null) => {
    if (linkMode) {
      void handleLinkTap(`device:${deviceId}`, point);
      return;
    }
    if (pathMode) {
      handlePathClick(deviceId);
      return;
    }
    setSelectedDeviceId(deviceId);
    setSelectedRelationshipId(null);
  };

  zoneLinkTapRef.current = linkMode && !preset ? (group, point) => void handleLinkTap(`group:${group}`, point) : null;

  linkKeyRef.current = (event: KeyboardEvent) => {
    if (!canWrite || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector('[aria-modal="true"]')) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, select, textarea, [contenteditable='true']")) return;
    if (event.key === "l" || event.key === "L") {
      if (linkMode || liveGraph.devices.length >= 2) {
        event.preventDefault();
        toggleLinkMode();
      }
      return;
    }
    if (event.key === "Escape" && removedLinks && !linkMode) {
      setRemovedLinks(null);
      return;
    }
    if (event.key !== "Escape" || !linkMode) return;
    if (quickLink) setQuickLink(null);
    else if (linkSource) setLinkSource(null);
    else toggleLinkMode(false);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => linkKeyRef.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  backgroundTapRef.current = () => {
    if (linkMode) {
      setLinkSource(null);
      setLinkMessage(null);
      setQuickLink(null);
    }
    setSelectedDeviceId(null);
    setSelectedRelationshipId(null);
    if (pathNodeIds !== null || pathStartId !== null) clearPathHighlight();
  };

  const currentDisplayPrefsRef = useRef({
    preset,
    groupDisplayPrefs,
    edgeLabelFontSize,
    nodeLabelFontSize,
    groupZoneOpacityPercent,
    showGroupZoneBorders,
    hiddenGroupNames,
    showNodeIcons,
    showNodeLabels,
    showGroupZones,
  });
  currentDisplayPrefsRef.current = {
    preset,
    groupDisplayPrefs,
    edgeLabelFontSize,
    nodeLabelFontSize,
    groupZoneOpacityPercent,
    showGroupZoneBorders,
    hiddenGroupNames,
    showNodeIcons,
    showNodeLabels,
    showGroupZones,
  };

  serverSaveLayoutRef.current = (positions: Record<string, { x: number; y: number }>, immediate = false) => {
    if (immediate) setArrangeUndo(null);
    if (!accessToken || !layoutInitialLoadDoneRef.current) return;
    if (layoutSaveTimerRef.current) clearTimeout(layoutSaveTimerRef.current);
    const token = accessToken;
    const sanitizedPositions = sanitizeTopologyLayoutPositions(positions);
    const dp = currentDisplayPrefsRef.current;
    const save = () => {
      void api.saveTopologyLayout(token, {
        name: "__autosave__",
        positions: sanitizedPositions,
        display_prefs: {
          preset: dp.preset,
          groupDisplayPrefs: dp.groupDisplayPrefs,
          edgeLabelFontSize: dp.edgeLabelFontSize,
          nodeLabelFontSize: dp.nodeLabelFontSize,
          groupZoneOpacityPercent: dp.groupZoneOpacityPercent,
          showGroupZoneBorders: dp.showGroupZoneBorders,
          hiddenGroupNames: [...dp.hiddenGroupNames],
          showNodeIcons: dp.showNodeIcons,
          showNodeLabels: dp.showNodeLabels,
          showGroupZones: dp.showGroupZones,
        },
      }).catch((error: unknown) => {
        console.warn("Topology layout autosave failed", error);
      });
    };
    if (immediate) {
      save();
      return;
    }
    layoutSaveTimerRef.current = setTimeout(save, 2000);
  };

  useEffect(() => {
    setLiveGraph((current) => ({
      devices: graph.devices.map((incoming) => ({
        ...incoming,
        ...pendingDevicePatchesRef.current[incoming.id],
      })),
      relationships: graph.relationships.map((incoming) => {
        const existing = current.relationships.find((row) => row.id === incoming.id);
        const pending = pendingRelationshipPatchesRef.current[incoming.id];
        return {
          ...incoming,
          ...pending,
          allow_outbound: pending?.allow_outbound ?? incoming.allow_outbound ?? existing?.allow_outbound ?? true,
          allow_inbound: pending?.allow_inbound ?? incoming.allow_inbound ?? existing?.allow_inbound ?? true,
        };
      }),
    }));
  }, [graph]);

  const selectedDevice = liveGraph.devices.find((device) => device.id === selectedDeviceId) ?? null;
  const selectedRelationship = liveGraph.relationships.find((relationship) => relationship.id === selectedRelationshipId) ?? null;
  const quickRelationship = quickLink ? liveGraph.relationships.find((relationship) => relationship.id === quickLink.relationshipId) ?? null : null;
  const closeQuickLink = useCallback(() => setQuickLink(null), []);
  const showDetailsPanel = selectedDevice !== null || selectedRelationship !== null;

  useEffect(() => {
    onSelectedDeviceChange(selectedDevice);
  }, [onSelectedDeviceChange, selectedDevice]);

  function applyAutosaveLayout(layout: TopologyLayout) {
    const autosavePositions = sanitizeTopologyLayoutPositions(layout.positions);
    const autosaveTs = new Date(layout.updated_at).getTime();
    layoutPositionsRef.current = autosavePositions;
    writeSavedTopologyLayoutMeta(userId, { savedAt: autosaveTs });
    window.localStorage.setItem(savedTopologyLayoutKey(userId), JSON.stringify(autosavePositions));
    fitOnNextRenderRef.current = true;
    skipPersistOnNextRenderRef.current = true;
    setPreset(validPreset(layout.display_prefs?.preset));
    if (layout.display_prefs) {
      const dp = layout.display_prefs;
      if (dp.groupDisplayPrefs !== undefined) setGroupDisplayPrefs(dp.groupDisplayPrefs);
      if (dp.edgeLabelFontSize !== undefined) setEdgeLabelFontSize(dp.edgeLabelFontSize);
      if (dp.nodeLabelFontSize !== undefined) setNodeLabelFontSize(dp.nodeLabelFontSize);
      if (dp.groupZoneOpacityPercent !== undefined) setGroupZoneOpacityPercent(dp.groupZoneOpacityPercent);
      if (dp.showGroupZoneBorders !== undefined) setShowGroupZoneBorders(dp.showGroupZoneBorders);
      if (dp.hiddenGroupNames !== undefined) setHiddenGroupNames(new Set(dp.hiddenGroupNames));
      if (dp.showNodeIcons !== undefined) setShowNodeIcons(dp.showNodeIcons);
      setShowGroupZones(dp.showGroupZones ?? true);
      if (dp.showNodeLabels !== undefined) setShowNodeLabels(dp.showNodeLabels);
      try { localStorage.setItem(`netmap.edge-label-size.${userId}`, String(dp.edgeLabelFontSize ?? DEFAULT_EDGE_LABEL_FONT_SIZE)); } catch {}
      try { localStorage.setItem(`netmap.node-label-size.${userId}`, String(dp.nodeLabelFontSize ?? DEFAULT_NODE_LABEL_FONT_SIZE)); } catch {}
      try { localStorage.setItem(`netmap.topology-hidden-groups.${userId}`, JSON.stringify(dp.hiddenGroupNames ?? [])); } catch {}
    }
    setLayoutRevision((c) => c + 1);
  }

  function currentDisplayPrefsSnapshot(): TopologyDisplayPrefs {
    const dp = currentDisplayPrefsRef.current;
    return {
      preset: dp.preset,
      groupDisplayPrefs: dp.groupDisplayPrefs,
      edgeLabelFontSize: dp.edgeLabelFontSize,
      nodeLabelFontSize: dp.nodeLabelFontSize,
      groupZoneOpacityPercent: dp.groupZoneOpacityPercent,
      showGroupZoneBorders: dp.showGroupZoneBorders,
      hiddenGroupNames: [...dp.hiddenGroupNames],
      showNodeIcons: dp.showNodeIcons,
      showNodeLabels: dp.showNodeLabels,
      showGroupZones: dp.showGroupZones,
    };
  }

  async function refreshSavedLayouts() {
    if (!accessToken) return;
    const layouts = await api.topologyLayouts(accessToken);
    setSavedLayouts(layouts.filter((l) => l.name !== "__autosave__"));
  }

  function loadNamedLayout(layout: TopologyLayout) {
    flushSync(() => applyAutosaveLayout(layout));
    // Persist the loaded layout as the new autosave canvas state immediately;
    // the display-prefs effect re-saves with the freshly applied prefs after
    // this render if they changed.
    serverSaveLayoutRef.current(sanitizeTopologyLayoutPositions(layout.positions), true);
    setShowLayoutsModal(false);
  }

  useEffect(() => {
    layoutPositionsRef.current = readSavedTopologyLayout(userId);
    const displayPrefs = readTopologyDisplayPrefs(userId);
    setPreset(validPreset(displayPrefs.preset));
    setGroupDisplayPrefs(displayPrefs.groups);
    setNodeLabelFontSize(displayPrefs.nodeLabelFontSize ?? (Number(localStorage.getItem(`netmap.node-label-size.${userId}`)) || DEFAULT_NODE_LABEL_FONT_SIZE));
    setEdgeLabelFontSize(Number(localStorage.getItem(`netmap.edge-label-size.${userId}`)) || DEFAULT_EDGE_LABEL_FONT_SIZE);
    fitOnNextRenderRef.current = true;
    setLayoutRevision((current) => current + 1);
  }, [userId]);

  useEffect(() => {
    writeTopologyDisplayPrefs(userId, {
      preset,
      groups: groupDisplayPrefs,
      groupZoneOpacityPercent,
      showGroupZoneBorders,
      showNodeIcons,
      showNodeLabels,
      showGroupZones,
      nodeLabelFontSize,
    });
  }, [preset, groupDisplayPrefs, groupZoneOpacityPercent, nodeLabelFontSize, showGroupZoneBorders, showGroupZones, showNodeIcons, showNodeLabels, userId]);

  useEffect(() => {
    serverSaveLayoutRef.current(layoutPositionsRef.current);
  }, [preset, groupDisplayPrefs, edgeLabelFontSize, groupZoneOpacityPercent, hiddenGroupNames, nodeLabelFontSize, showGroupZoneBorders, showGroupZones, showNodeIcons, showNodeLabels]);

  useEffect(() => {
    if (!accessToken) {
      setSavedLayouts([]);
      setGroups([]);
      setSites([]);
      layoutInitialLoadDoneRef.current = false;
      return;
    }
    layoutInitialLoadDoneRef.current = false;
    const token = accessToken;
    let cancelled = false;
    async function loadSavedLayouts() {
      try {
        const layouts = await api.topologyLayouts(token);
        if (!cancelled) {
          setSavedLayouts(layouts.filter((l) => l.name !== "__autosave__"));
          const autosave = layouts.find((l) => l.name === "__autosave__");
          if (autosave) {
            applyAutosaveLayout(autosave);
          }
          layoutInitialLoadDoneRef.current = true;
        }
      } catch (err) {
        if (!cancelled) {
          layoutInitialLoadDoneRef.current = true;
          setTopologyError(err instanceof Error ? err.message : "Unable to load saved layouts");
        }
      }
    }
    async function loadGroups() {
      try {
        const rows = await api.topologyGroups(token);
        if (!cancelled) {
          setGroups(rows);
        }
      } catch {
        // topology remains functional without group metadata
      }
    }
    async function loadSites() {
      try {
        const rows = await api.sites(token);
        if (!cancelled) {
          setSites(rows);
        }
      } catch {
        // topology remains functional without site metadata
      }
    }
    async function loadSnmpProfiles() {
      try {
        const rows = await api.listSnmpProfiles(token);
        if (!cancelled) {
          setSnmpProfiles(rows);
        }
      } catch {
        // SNMP controls remain optional
      }
    }
    loadSavedLayouts();
    void loadGroups();
    void loadSites();
    void loadSnmpProfiles();
    return () => {
      cancelled = true;
    };
  }, [accessToken, userId]);

  const liveStatusByDeviceId = useMemo(
    () => new Map(liveStatuses.map((row) => [row.device_id, row])),
    [liveStatuses],
  );
  const canvasGraph = useMemo(() => presetGraph(liveGraph, preset), [liveGraph, preset]);
  const filteredGraph = useMemo(() => {
    const disabledIds = new Set(
      canvasGraph.devices.filter((d) => d.status === "disabled").map((d) => d.id),
    );
    let base: TopologyGraph = disabledIds.size > 0 ? {
      devices: canvasGraph.devices.filter((d) => d.status !== "disabled"),
      relationships: canvasGraph.relationships.filter(
        (r) => !disabledIds.has(r.source_device_id) && !disabledIds.has(r.target_device_id),
      ),
    } : canvasGraph;

    if (selectedSiteId !== null) {
      const siteDeviceIds = new Set(
        base.devices.filter((d) => d.site_id === selectedSiteId).map((d) => d.id),
      );
      base = {
        devices: base.devices.filter((d) => siteDeviceIds.has(d.id)),
        relationships: base.relationships.filter(
          (r) => siteDeviceIds.has(r.source_device_id) && siteDeviceIds.has(r.target_device_id),
        ),
      };
    }

    if (hiddenGroupNames.size > 0) {
      const hiddenIds = new Set(
        base.devices
          .filter((d) => hiddenGroupNames.has(d.topology_group ?? "Ungrouped"))
          .map((d) => d.id),
      );
      base = {
        devices: base.devices.filter((d) => !hiddenIds.has(d.id)),
        relationships: base.relationships.filter(
          (r) => !hiddenIds.has(r.source_device_id) && !hiddenIds.has(r.target_device_id),
        ),
      };
    }

    return base;
  }, [hiddenGroupNames, canvasGraph, selectedSiteId]);
  const visibleGroupNames = useMemo(
    () => [...new Set(filteredGraph.devices.map((device) => device.topology_group))].sort(compareGroupLabels),
    [filteredGraph.devices],
  );

  // All groups from canvasGraph (includes hidden ones — needed for the visibility panel)
  const allGroupNames = useMemo(() => {
    const names = new Set<string>();
    for (const d of canvasGraph.devices) {
      if (d.status !== "disabled") names.add(d.topology_group ?? "Ungrouped");
    }
    return [...names].sort(compareGroupLabels);
  }, [canvasGraph.devices]);

  // Device count per group (non-disabled), shared by the entity list and the
  // toolbar's group-visibility dropdown.
  const groupDeviceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of canvasGraph.devices) {
      if (d.status === "disabled") continue;
      const name = d.topology_group ?? "Ungrouped";
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }, [canvasGraph.devices]);

  useEffect(() => {
    localStorage.setItem(`netmap.topology-hidden-groups.${userId}`, JSON.stringify([...hiddenGroupNames]));
  }, [hiddenGroupNames, userId]);
  const topoStatusCounts = useMemo(() => {
    let online = 0, offline = 0;
    for (const d of filteredGraph.devices) {
      if (isDeviceMonitoringPaused(d)) continue;
      const s = liveStatusByDeviceId.get(d.id)?.status ?? d.monitor_status ?? d.status;
      if (s === "online") online++;
      else if (s === "offline") offline++;
    }
    return { online, offline };
  }, [filteredGraph.devices, liveStatusByDeviceId]);
  const groupOptions = useMemo(
    () => Object.fromEntries(Object.entries(groupDisplayPrefs).map(([groupName, prefs]) => [
      groupName,
      { spacingScale: prefs.spacingScalePercent / 100, maxDevicesPerRow: prefs.maxDevicesPerRow },
    ])),
    [groupDisplayPrefs],
  );
  const selectedGroupForDisplay = visibleGroupNames.includes(chosenDisplayGroup)
    ? chosenDisplayGroup
    : visibleGroupNames.length > 1 ? ALL_GROUPS : visibleGroupNames[0] ?? "Ungrouped";
  const allGroupsSelected = selectedGroupForDisplay === ALL_GROUPS;
  const displayGroups = allGroupsSelected ? visibleGroupNames : [selectedGroupForDisplay];
  function groupDisplay(name: string) {
    const stored = groupDisplayPrefs[name] ?? DEFAULT_GROUP_DISPLAY;
    return {
      ...stored,
      nodeScalePercent: Math.max(MIN_NODE_SCALE_PERCENT, Math.min(MAX_NODE_SCALE_PERCENT, stored.nodeScalePercent)),
      labelFontSize: Math.max(MIN_NODE_LABEL_FONT_SIZE, Math.min(MAX_NODE_LABEL_FONT_SIZE, stored.labelFontSize ?? nodeLabelFontSize)),
      layoutShape: stored.layoutShape ?? "grid",
      maxRings: stored.maxRings ?? 1,
    };
  }
  const shownDisplays = displayGroups.map(groupDisplay);
  const activeGroupDisplay = shownDisplays[0] ?? groupDisplay(selectedGroupForDisplay);
  const mixedGroupDisplay = new Set(
    (Object.keys(activeGroupDisplay) as (keyof GroupDisplayPref)[]).filter((key) => shownDisplays.some((display) => display[key] !== activeGroupDisplay[key])),
  );

  const displaySlidersAtDefault =
    shownDisplays.every((display) => display.nodeScalePercent === DEFAULT_GROUP_DISPLAY.nodeScalePercent
      && display.spacingScalePercent === DEFAULT_GROUP_DISPLAY.spacingScalePercent
      && display.maxDevicesPerRow === DEFAULT_GROUP_DISPLAY.maxDevicesPerRow
      && !display.perRowChosen
      && display.maxRings === 1
      && display.labelFontSize === DEFAULT_NODE_LABEL_FONT_SIZE)
    && groupZoneOpacityPercent === DEFAULT_GROUP_ZONE_OPACITY_PERCENT
    && edgeLabelFontSize === DEFAULT_EDGE_LABEL_FONT_SIZE;

  const groupMetaByName = useMemo(() => {
    const map = new Map<string, { kind: "network" | "cloud"; provider: string | null }>();
    if (preset) return map;
    for (const group of groups) {
      const meta = { kind: group.kind === "cloud" ? "cloud" as const : "network" as const, provider: group.provider ?? null };
      map.set(group.name, meta);
      if (group.display_name) map.set(group.display_name, meta);
    }
    return map;
  }, [groups, preset]);

  const refreshOverlayNodes = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    const nextMiniNodes: MiniMapNode[] = [];
    const nextNodes = filteredGraph.devices
      .map((device) => {
        const node = cy.$id(`device-${device.id}`);
        if (node.length === 0) {
          return null;
        }
        const position = node.renderedPosition();
        const label = deviceLabel(device);
        const groupName = device.topology_group ?? "Ungrouped";
        const nodeScale = Math.max(
          MIN_NODE_SCALE_PERCENT / 100,
          Math.min(MAX_NODE_SCALE_PERCENT / 100, Number(node.data("nodeScale") ?? DEFAULT_NODE_SCALE_PERCENT / 100)),
        );
        const labelFontSize = Math.max(
          MIN_NODE_LABEL_FONT_SIZE,
          Math.min(MAX_NODE_LABEL_FONT_SIZE, groupDisplayPrefs[groupName]?.labelFontSize ?? nodeLabelFontSize),
        );
        const liveStatus = isDeviceMonitoringPaused(device)
          ? "paused"
          : (liveStatusByDeviceId.get(device.id)?.status ?? device.monitor_status ?? device.status);
        const colorStatus = liveStatus === "paused" ? "unknown" : liveStatus;
        const color = device.color || statusColor(colorStatus);
        const modelPosition = node.position();
        nextMiniNodes.push({ id: device.id, x: modelPosition.x, y: modelPosition.y, color });
        return {
          id: device.id,
          x: position.x,
          y: position.y,
          lines: label.split("\n"),
          color,
          icon: resolveDeviceIcon(device.icon),
          size: Math.round(BASE_DEVICE_ICON_SIZE * nodeScale),
          labelFontSize,
          status: liveStatus,
          down: isUnexpectedlyDown(device, liveStatus),
        };
      })
      .filter((row): row is { id: number; x: number; y: number; lines: string[]; color: string; icon: DeviceIcon; size: number; labelFontSize: number; status: string; down: boolean } => row !== null);
    setOverlayNodes((current) => (sameOverlayRows(current, nextNodes) ? current : nextNodes));
    const zoom = cy.zoom();
    const nodeScreen = Math.max(0.15, Math.min(8, zoom));
    const nodeRects: Rect[] = nextNodes.map((node) => {
      const frame = showNodeIcons ? Math.max(40, node.size + 14) : 0;
      const lines = !showNodeLabels || zoom < 0.35 ? [] : zoom < 0.6 ? [node.lines[0].slice(0, 15)] : node.lines;
      const text = lines.length > 0 ? lines.length * node.labelFontSize * 1.25 + 8 : 0;
      const width = Math.max(frame, ...lines.map((line) => Math.min(11, line.length * 0.58) * node.labelFontSize + 16));
      const [halfWidth, halfHeight] = [(width * nodeScreen) / 2, ((frame + text + (frame && text ? 6 : 0)) * nodeScreen) / 2];
      return { x1: node.x - halfWidth, x2: node.x + halfWidth, y1: node.y - halfHeight, y2: node.y + halfHeight };
    });
    const boxes = cy.$("node.zone").map((zone) => {
      const label = String(zone.data("label") ?? "Ungrouped");
      const bounds = zone.renderedBoundingBox();
      let online = 0;
      let down = 0;
      for (const device of filteredGraph.devices) {
        if ((device.topology_group ?? "Ungrouped") !== label) continue;
        const liveStatus = isDeviceMonitoringPaused(device)
          ? "paused"
          : (liveStatusByDeviceId.get(device.id)?.status ?? device.monitor_status ?? device.status);
        if (liveStatus === "online") online++;
        else if (isUnexpectedlyDown(device, liveStatus)) down++;
      }
      const meta = groupMetaByName.get(label);
      return {
        id: zone.id(),
        label,
        x1: bounds.x1,
        x2: bounds.x2,
        y1: bounds.y1,
        y2: bounds.y2,
        online,
        down,
        kind: meta?.kind === "cloud" ? "cloud" as const : "network" as const,
        provider: meta?.provider ?? null,
      };
    });
    const titles = placeTitles(boxes, nodeRects);
    cy.scratch("titleCounts", new Map(boxes.map(({ id, online, down }) => [id, { online, down }])));
    const nextGroups = boxes.map(({ id, label, online, down, kind, provider }, index) => ({ id, label, ...titles[index], online, down, kind, provider }));
    setOverlayGroups((current) => (sameOverlayRows(current, nextGroups) ? current : nextGroups));
    const relationshipById = new Map(filteredGraph.relationships.map((relationship) => [relationship.id, relationship]));
    const linkRows = cy.$("edge").map((edge) => {
      const id = Number(edge.id().replace("relationship-", ""));
      const relationship = relationshipById.get(id);
      return {
        id,
        from: (edge as EdgeSingular).renderedSourceEndpoint(),
        to: (edge as EdgeSingular).renderedTargetEndpoint(),
        middle: (edge as EdgeSingular).renderedMidpoint(),
        label: relationship?.relationship_type ?? String(edge.data("label") ?? "Link"),
        speed: relationship?.link_speed_mbps != null ? formatLinkSpeed(relationship.link_speed_mbps) : null,
      };
    });
    const spots = placeLinkLabels(
      linkRows,
      [...nodeRects, ...boxes.flatMap((box, index) => titleRects(titles[index], box))],
      edgeLabelFontSize,
      Math.max(0.55, Math.min(2, zoom)),
    );
    const nextLinks = linkRows.map(({ id, label, speed }, index) => ({ id, ...spots[index], label, speed }));
    setOverlayLinks((current) => (sameOverlayRows(current, nextLinks) ? current : nextLinks));
    setMinimapNodes((current) => (sameOverlayRows(current, nextMiniNodes) ? current : nextMiniNodes));
    const extent = cy.extent();
    const nextExtent = { x1: extent.x1, y1: extent.y1, x2: extent.x2, y2: extent.y2 };
    setMinimapExtent((current) => (current && sameOverlayRows([current], [nextExtent]) ? current : nextExtent));
  }, [activeIconPackId, iconsRevision, filteredGraph.devices, edgeLabelFontSize, groupDisplayPrefs, groupMetaByName, liveStatusByDeviceId, nodeLabelFontSize, showNodeIcons, showNodeLabels]);

  useEffect(() => {
    refreshOverlayNodesRef.current = refreshOverlayNodes;
  }, [refreshOverlayNodes]);

  useEffect(() => {
    const justClosed = previousShowDeviceFormRef.current && !showDeviceForm;
    previousShowDeviceFormRef.current = showDeviceForm;
    if (!justClosed) {
      return;
    }
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    window.requestAnimationFrame(() => {
      if (cy.destroyed()) return;
      cy.resize();
      refreshOverlayNodes();
    });
  }, [refreshOverlayNodes, showDeviceForm]);

  // The poll below reads the latest token and device list through refs so a
  // token rotation or a graph patch (useGraphData's own monitoring poll
  // updates liveGraph every cycle) does not tear down and restart it.
  const liveStatusTokenRef = useRef(accessToken);
  liveStatusTokenRef.current = accessToken;
  const liveStatusDevicesRef = useRef(liveGraph.devices);
  liveStatusDevicesRef.current = liveGraph.devices;
  const hasLiveStatusToken = Boolean(accessToken);
  const hasLiveStatusDevices = liveGraph.devices.length > 0;

  async function refreshLiveStatuses(silent = false) {
    const token = liveStatusTokenRef.current;
    if (!token || !livePingEnabled) {
      setLiveStatuses([]);
      return;
    }
    try {
      const rows = await api.listMonitoringDevices(token);
      const visibleIds = new Set(liveStatusDevicesRef.current.map((device) => device.id));
      setLiveStatuses(rows
        .filter((row) => visibleIds.has(row.device_id))
        .map((row) => ({
          device_id: row.device_id,
          status: row.status === "online" || row.status === "offline" || row.status === "warning" || row.status === "unknown" || row.status === "disabled" ? row.status : "unknown",
          latency_ms: row.avg_rtt_24h,
          last_checked_at: row.last_checked ?? new Date().toISOString(),
          error: null,
        })));
    } catch (err) {
      if (!silent) {
        setTopologyError(err instanceof Error ? err.message : "Unable to refresh live status");
      }
    }
  }

  useEffect(() => {
    if (!livePingEnabled || !hasLiveStatusToken || !hasLiveStatusDevices) {
      setLiveStatuses([]);
      return;
    }
    let cancelled = false;
    let intervalId = 0;
    async function loadStatuses(initialLoad: boolean) {
      if (initialLoad) {
        await refreshLiveStatuses();
        return;
      }
      if (cancelled) {
        return;
      }
      await refreshLiveStatuses(true);
    }
    void loadStatuses(true);
    intervalId = window.setInterval(() => {
      void loadStatuses(false);
    }, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
    // Token and device list are read through refs (see above).
  }, [hasLiveStatusToken, livePingEnabled, hasLiveStatusDevices]);

  // Devices whose live status changed since the previous poll get a short
  // attention pulse so outages/recoveries draw the eye on a busy map.
  useEffect(() => {
    const previous = prevLiveStatusRef.current;
    const next = new Map<number, string>();
    const changed: number[] = [];
    liveStatusByDeviceId.forEach((row, deviceId) => {
      next.set(deviceId, row.status);
      const before = previous.get(deviceId);
      if (before !== undefined && before !== row.status) changed.push(deviceId);
    });
    prevLiveStatusRef.current = next;
    if (changed.length === 0) return;
    setRecentlyChangedIds((current) => new Set([...current, ...changed]));
    const timer = window.setTimeout(() => {
      setRecentlyChangedIds((current) => {
        const copy = new Set(current);
        for (const id of changed) copy.delete(id);
        return copy;
      });
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [liveStatusByDeviceId]);

  useEffect(() => {
    if (!canViewSecurity || !accessToken || !selectedDevice) {
      setDeviceSecuritySummary(null);
      return;
    }
    const token = accessToken;
    const deviceId = selectedDevice.id;
    let cancelled = false;
    async function loadDeviceSummary() {
      setDeviceSecurityLoading(true);
      try {
        const summary = await api.deviceSecurityEvents(token, deviceId, {
          window_hours: correlationWindowHours,
          limit: 8,
        });
        if (!cancelled) {
          setDeviceSecuritySummary(summary);
        }
      } catch (err) {
        if (!cancelled) {
          setTopologyError(err instanceof Error ? err.message : "Unable to load device security activity");
        }
      } finally {
        if (!cancelled) {
          setDeviceSecurityLoading(false);
        }
      }
    }
    loadDeviceSummary();
    return () => {
      cancelled = true;
    };
  }, [accessToken, canViewSecurity, correlationWindowHours, selectedDevice]);

  useEffect(() => {
    const canvas = containerRef.current;
    const host = canvas?.parentElement;
    if (!canvas || !host) return;
    const onWheel = (event: WheelEvent) => {
      const cy = cyRef.current;
      if (!cy || !canvas.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = canvas.getBoundingClientRect();
      cy.zoom({
        level: cy.zoom() * wheelZoomFactor(event),
        renderedPosition: { x: event.clientX - rect.left, y: event.clientY - rect.top },
      });
    };
    host.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => host.removeEventListener("wheel", onWheel, { capture: true });
  }, []);

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }

    if (!cyRef.current) {
      // Pan, zoom and render fire many times per frame while the user drags
      // or zooms; coalesce them into one overlay refresh per animation frame.
      const scheduleOverlayRefresh = () => {
        if (overlayRefreshFrameRef.current) return;
        overlayRefreshFrameRef.current = window.requestAnimationFrame(() => {
          overlayRefreshFrameRef.current = 0;
          refreshOverlayNodesRef.current();
        });
      };
      cyRef.current = cytoscape({
        container: containerRef.current,
        layout: { name: "preset", fit: true, padding: 36 },
        boxSelectionEnabled: true,
        zoomingEnabled: true,
        userZoomingEnabled: true,
        style: buildCytoscapeStylesheet(edgeLabelFontSize),
      });
      cyRef.current.on("tap", "node.device", (event) => {
        deviceTapRef.current(Number(event.target.id().replace("device-", "")), tapScreenPoint(event));
      });
      cyRef.current.on("select unselect", "node.device", () => {
        const ids =
          cyRef.current
            ?.$("node.device:selected")
            .map((node) => Number(node.id().replace("device-", ""))) ?? [];
        setBulkSelectedIds(ids);
      });
      cyRef.current.on("tap", "edge", (event) => {
        setSelectedRelationshipId(Number(event.target.id().replace("relationship-", "")));
        setSelectedDeviceId(null);
      });
      cyRef.current.on("mouseover", "node.device", (event) => {
        const node = event.target;
        setCanvasHoveredDeviceId(Number(node.id().replace("device-", "")));
        node.addClass("hovered");
        node.connectedEdges().addClass("hovered");
      });
      cyRef.current.on("mouseout", "node.device", (event) => {
        const node = event.target;
        setCanvasHoveredDeviceId(null);
        node.removeClass("hovered");
        node.connectedEdges().removeClass("hovered");
      });
      cyRef.current.on("tap", (event) => {
        if (event.target === cyRef.current) {
          backgroundTapRef.current();
        }
      });
      cyRef.current.on("tap", "node.zone", (event) => {
        const label = event.target.data("label") as string | undefined;
        if (label && zoneLinkTapRef.current) {
          zoneLinkTapRef.current(label, tapScreenPoint(event));
          return;
        }
        if (label) setGroupForDisplayRef.current(label);
      });
      cyRef.current.on("dragfree", "node.device", () => {
        persistCurrentTopologyLayout(cyRef.current, userIdRef.current, layoutPositionsRef);
        serverSaveLayoutRef.current(layoutPositionsRef.current, true);
        refreshOverlayNodesRef.current();
      });
      cyRef.current.on("dragfree", "node.zone", () => {
        persistCurrentTopologyLayout(cyRef.current, userIdRef.current, layoutPositionsRef);
        serverSaveLayoutRef.current(layoutPositionsRef.current, true);
        refreshOverlayNodesRef.current();
      });
      cyRef.current.on("zoom", () => {
        const cy = cyRef.current;
        if (!cy) return;
        setCyZoom(cy.zoom());
        scheduleOverlayRefresh();
      });
      cyRef.current.on("pan", scheduleOverlayRefresh);
      cyRef.current.on("render", scheduleOverlayRefresh);
      refreshOverlayNodes();
    }
  }, [userId]);

  // Tear Cytoscape down on unmount and drop the pending debounced autosave
  // (cancel, not flush) so nothing writes the layout after navigating away.
  useEffect(() => () => {
    if (overlayRefreshFrameRef.current) {
      window.cancelAnimationFrame(overlayRefreshFrameRef.current);
      overlayRefreshFrameRef.current = 0;
    }
    if (layoutSaveTimerRef.current) {
      clearTimeout(layoutSaveTimerRef.current);
      layoutSaveTimerRef.current = null;
    }
    cyRef.current?.destroy();
    cyRef.current = null;
  }, []);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    cy.$("edge").style("font-size", edgeLabelFontSize);
    const frame = requestAnimationFrame(() => {
      const palette = topologyPalette(theme === "dark");
      cy.$("node.device").style("color", palette.canvasText);
      cy.$("node.zone").forEach((n) => {
        n.data("zoneLabelColor", palette.liveZoneLabel);
        n.data("zoneBgColor", palette.liveZoneFill);
        n.data("zoneBorderColor", palette.liveZoneBorder);
      });
      cy.$("edge").style("color", palette.canvasText);
      cy.$("edge").style("text-background-color", palette.edgeLabelBg);
      cy.$("edge").style("text-border-color", palette.edgeLabelBorder);
    });
    return () => cancelAnimationFrame(frame);
  }, [theme, darkStyle, layoutRevision, filteredGraph, edgeLabelFontSize]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    const hadVisibleElements = cy.$("node.device").length > 0;
    const palette = topologyPalette(theme === "dark");
    if (!skipPersistOnNextRenderRef.current) {
      persistCurrentTopologyLayout(cy, userId, layoutPositionsRef);
    }
    skipPersistOnNextRenderRef.current = false;
    const layout = buildDiagramLayout(filteredGraph, layoutPositionsRef.current, {
      groupOptions,
    });
    const validNodeIds = new Set<string>([
      ...(showGroupZones ? layout.groups : []).map((group) => group.id),
      ...filteredGraph.devices.map((device) => `device-${device.id}`),
    ]);
    cy.batch(() => {
      cy.elements().remove();
      cy.add([
        ...(showGroupZones ? layout.groups : []).map((group) => {
          const meta = groupMetaByName.get(group.label);
          const isCloud = meta?.kind === "cloud";
          return {
            group: "nodes" as const,
            classes: isCloud ? "zone zone-cloud" : "zone",
            data: {
              id: group.id,
              label: group.label,
              kind: isCloud ? "cloud" : "network",
              provider: meta?.provider ?? null,
              zoneLabelColor: palette.liveZoneLabel,
              zoneBgColor: palette.liveZoneFill,
              zoneBorderColor: palette.liveZoneBorder,
            },
          };
        }),
        ...filteredGraph.devices.map((device) => {
          const liveStatus = isDeviceMonitoringPaused(device)
            ? "paused"
            : (liveStatusByDeviceId.get(device.id)?.status ?? device.monitor_status ?? "unknown");
          const colorStatus = liveStatus === "paused" ? "unknown" : liveStatus;
          const nodeColor = device.color || statusColor(colorStatus);
          const groupName = device.topology_group ?? "Ungrouped";
          const nodeScale = (groupDisplayPrefs[groupName]?.nodeScalePercent ?? DEFAULT_NODE_SCALE_PERCENT) / 100;
          const iconSize = Math.round(BASE_DEVICE_ICON_SIZE * Math.max(MIN_NODE_SCALE_PERCENT / 100, Math.min(MAX_NODE_SCALE_PERCENT / 100, nodeScale)));
          const hitSize = Math.max(36, iconSize + 14);
          return {
            group: "nodes" as const,
            classes: `device status-${liveStatus}`,
            data: {
              id: `device-${device.id}`,
              label: deviceLabel(device),
              labelColor: palette.canvasText,
              color: nodeColor,
              iconUrl: deviceIconUrl(device.icon, nodeColor),
              icon: resolveDeviceIcon(device.icon),
              parent: showGroupZones ? groupId(device.topology_group) : undefined,
              nodeScale,
              hitSize,
            },
            position: layout.positions[`device-${device.id}`],
          };
        }),
        ...filteredGraph.relationships.map((relationship) => {
          // If a metadata-based group endpoint is unavailable in current view,
          // fall back to the backing device endpoint so render never crashes.
          const preferredSource = relationshipVisualSourceNodeId(relationship);
          const preferredTarget = relationshipVisualTargetNodeId(relationship);
          const source = validNodeIds.has(preferredSource) ? preferredSource : `device-${relationship.source_device_id}`;
          const target = validNodeIds.has(preferredTarget) ? preferredTarget : `device-${relationship.target_device_id}`;
          const speed = relationship.link_speed_mbps ?? null;
          return {
            group: "edges" as const,
            data: {
              id: `relationship-${relationship.id}`,
              source,
              target,
              label: speed !== null
                ? `${relationship.relationship_type} · ${formatLinkSpeed(speed)}`
                : relationship.relationship_type,
              notes: relationship.notes,
              linkWidth: linkSpeedEdgeWidth(speed),
              edgeLabelColor: palette.edgeText,
              edgeLabelBg: palette.edgeLabelBg,
              edgeBorderColor: palette.edgeLabelBorder,
            },
          };
        }),
      ]);
    });
    cy.layout({ name: "preset", fit: false, padding: 36 }).run();
    // Rebuilding elements drops classes — restore an active path highlight so
    // the 30s live-status refresh doesn't silently clear it.
    if (pathElementIdsRef.current.length > 0) {
      let pathElements = cy.collection();
      for (const elementId of pathElementIdsRef.current) {
        pathElements = pathElements.union(cy.$id(elementId));
      }
      if (pathElements.length > 0) {
        cy.batch(() => {
          pathElements.addClass("path-highlight");
          cy.elements("node.device, edge").not(pathElements).addClass("path-dim");
        });
      }
    }
    refreshOverlayNodes();
    const currentGroupIds = new Set(layout.groups.map((g) => g.id));
    if (knownGroupIdsRef.current.size > 0 && layout.groups.some((g) => !knownGroupIdsRef.current.has(g.id))) {
      fitOnNextRenderRef.current = true;
    }
    knownGroupIdsRef.current = currentGroupIds;
    if (fitOnNextRenderRef.current || !hadVisibleElements) {
      fitClearOfControls(cy);
      fitOnNextRenderRef.current = false;
    }
  }, [activeIconPackId, iconsRevision, filteredGraph, groupDisplayPrefs, groupMetaByName, groupOptions, layoutRevision, liveStatusByDeviceId, showGroupZones, theme, userId]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    cy.$("node.device").unselect();
    if (selectedDeviceId === null) {
      return;
    }
    const node = cy.$id(`device-${selectedDeviceId}`);
    if (node.length > 0) {
      node.select();
      return;
    }
    setSelectedDeviceId(null);
  }, [selectedDeviceId, filteredGraph.devices]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    cy.$("edge").unselect();
    if (selectedRelationshipId === null) {
      return;
    }
    const edge = cy.$id(`relationship-${selectedRelationshipId}`);
    if (edge.length > 0) {
      edge.select();
      return;
    }
    setSelectedRelationshipId(null);
  }, [selectedRelationshipId, filteredGraph.relationships]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    window.requestAnimationFrame(() => { if (!cy.destroyed()) cy.resize(); });
  }, [showDetailsPanel]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    cy.$("node.zone").forEach((node) => {
      const cloud = node.hasClass("zone-cloud");
      node.style({
        "background-opacity": groupZoneOpacityPercent === 0
          ? 0
          : 0.16 + (groupZoneOpacityPercent / 100) * 0.42,
        "border-opacity": showGroupZoneBorders ? (cloud ? 0.9 : 0.72) : 0,
        "border-width": showGroupZoneBorders ? (cloud ? 2 : 1) : 0,
        "border-style": cloud ? "dashed" : "solid",
      });
    });
  }, [groupMetaByName, groupZoneOpacityPercent, layoutRevision, showGroupZoneBorders]);

  useEffect(() => {
    if (!jumpTarget) {
      return;
    }
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    const node = cy.$id(`device-${jumpTarget.deviceId}`);
    if (node.length === 0) {
      return;
    }
    setSelectedDeviceId(jumpTarget.deviceId);
    node.select();
    cy.animate({
      center: { eles: node },
      duration: 220,
    });
    node.addClass("focus-pulse");
    const timeout = window.setTimeout(() => node.removeClass("focus-pulse"), 1200);
    return () => window.clearTimeout(timeout);
  }, [jumpTarget]);

  async function updateDevice(deviceId: number, payload: DevicePayload) {
    if (!accessToken) return;
    setBusy(true);
    setTopologyError(null);
    pendingDevicePatchesRef.current[deviceId] = {
      display_name: payload.display_name,
      hostname: payload.hostname,
      ip_address: payload.ip_address ?? "",
      mac_address: payload.mac_address,
      vendor: payload.vendor,
      os: payload.os,
      device_type: payload.device_type,
      status: payload.status,
      lifecycle: payload.lifecycle ?? "active",
      monitoring_paused: payload.monitoring_paused ?? false,
      expected_status: payload.expected_status ?? "online",
      monitor_target: payload.monitor_target ?? "ip",
      monitor_hostname: payload.monitor_hostname ?? null,
      ...(payload.remote_access !== undefined && { remote_access: payload.remote_access }),
      icon: payload.icon,
      color: payload.color,
      vlan_id: payload.vlan_id,
      subnet: payload.subnet,
      topology_group_id: payload.topology_group_id,
      site_id: payload.site_id,
      snmp_profile_id: payload.snmp_profile_id,
      tags: payload.tags,
      notes: payload.notes,
    };
    setLiveGraph((current) => ({
      ...current,
      devices: current.devices.map((device) =>
        device.id === deviceId
          ? {
              ...device,
              display_name: payload.display_name,
              hostname: payload.hostname,
              ip_address: payload.ip_address ?? "",
              mac_address: payload.mac_address,
              vendor: payload.vendor,
              os: payload.os,
              device_type: payload.device_type,
              status: payload.status,
              lifecycle: payload.lifecycle ?? "active",
              monitoring_paused: payload.monitoring_paused ?? false,
              expected_status: payload.expected_status ?? "online",
              monitor_target: payload.monitor_target ?? "ip",
              monitor_hostname: payload.monitor_hostname ?? null,
              ...(payload.remote_access !== undefined && { remote_access: payload.remote_access }),
              icon: payload.icon,
              color: payload.color,
              vlan_id: payload.vlan_id,
              subnet: payload.subnet,
              topology_group_id: payload.topology_group_id,
              site_id: payload.site_id,
              snmp_profile_id: payload.snmp_profile_id,
              topology_group: current.devices.find((row) => row.id === deviceId)?.topology_group ?? device.topology_group,
              tags: payload.tags,
              notes: payload.notes,
            }
          : device,
      ),
    }));
    try {
      const updated = await api.updateDevice(accessToken, deviceId, payload);
      delete pendingDevicePatchesRef.current[updated.id];
      setLiveGraph((current) => ({
        ...current,
        devices: current.devices.map((device) =>
          device.id === updated.id
            ? updated
            : device,
        ),
      }));
      void onGraphChange();
      toast.success("Device saved", { detail: deviceLabel(updated) });
    } catch (err) {
      delete pendingDevicePatchesRef.current[deviceId];
      setTopologyError(err instanceof Error ? err.message : "Unable to update device");
      void onGraphChange();
    } finally {
      setBusy(false);
    }
  }

  async function submitDevice(payload: DevicePayload) {
    if (!accessToken) return;
    setBusy(true);
    setTopologyError(null);
    try {
      const created = await createDeviceWithReservationConfirmation(accessToken, payload, confirmAction);
      if (!created) return;
      setLiveGraph((current) => ({
        ...current,
        devices: [...current.devices, created],
      }));
      setShowDeviceForm(false);
      setCloningDevice(null);
      toast.success(cloningDevice ? "Device cloned" : "Device added", { detail: deviceLabel(created) });
      void onGraphChange();
    } catch (err) {
      setTopologyError(err instanceof Error ? err.message : "Unable to save device");
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelectedDevice() {
    if (!accessToken || !selectedDevice) {
      return;
    }
    setBusy(true);
    setTopologyError(null);
    try {
      await api.deleteDevice(accessToken, selectedDevice.id);
      setLiveGraph((current) => ({
        ...current,
        devices: current.devices.filter((device) => device.id !== selectedDevice.id),
        relationships: current.relationships.filter(
          (relationship) =>
            relationship.source_device_id !== selectedDevice.id && relationship.target_device_id !== selectedDevice.id,
        ),
      }));
      setSelectedDeviceId(null);
      void onGraphChange();
    } catch (err) {
      setTopologyError(err instanceof Error ? err.message : "Unable to delete device");
    } finally {
      setBusy(false);
    }
  }

  async function submitRelationship(payload: RelationshipPayload) {
    if (!accessToken) {
      return;
    }
    setBusy(true);
    setTopologyError(null);
    try {
      const created = await api.createRelationship(accessToken, payload);
      setLiveGraph((current) => ({
        ...current,
        relationships: [...current.relationships, created],
      }));
      setShowRelationshipForm(false);
      void onGraphChange();
    } catch (err) {
      setTopologyError(err instanceof Error ? err.message : "Unable to save relationship");
    } finally {
      setBusy(false);
    }
  }

  async function updateSelectedRelationship(payload: {
    source_device_id: number;
    target_device_id: number;
    relationship_type: string;
    allow_outbound: boolean;
    allow_inbound: boolean;
    notes: string | null;
    link_speed_mbps: number | null;
  }) {
    if (!accessToken || !selectedRelationship) {
      return;
    }
    setBusy(true);
    setTopologyError(null);
    pendingRelationshipPatchesRef.current[selectedRelationship.id] = {
      source_device_id: payload.source_device_id,
      target_device_id: payload.target_device_id,
      relationship_type: payload.relationship_type,
      allow_outbound: payload.allow_outbound,
      allow_inbound: payload.allow_inbound,
      notes: payload.notes,
      link_speed_mbps: payload.link_speed_mbps,
    };
    setLiveGraph((current) => ({
      ...current,
      relationships: current.relationships.map((relationship) =>
        relationship.id === selectedRelationship.id
          ? {
              ...relationship,
              source_device_id: payload.source_device_id,
              target_device_id: payload.target_device_id,
              relationship_type: payload.relationship_type,
              allow_outbound: payload.allow_outbound,
              allow_inbound: payload.allow_inbound,
              notes: payload.notes,
              link_speed_mbps: payload.link_speed_mbps,
            }
          : relationship,
      ),
    }));
    try {
      const updated = await api.updateRelationship(accessToken, selectedRelationship.id, payload);
      setLiveGraph((current) => ({
        ...current,
        relationships: current.relationships.map((relationship) =>
          relationship.id === updated.id
            ? {
                ...relationship,
                ...updated,
                allow_outbound: updated.allow_outbound ?? payload.allow_outbound,
                allow_inbound: updated.allow_inbound ?? payload.allow_inbound,
              }
            : relationship,
        ),
      }));
      setShowRelationshipEditForm(false);
      void onGraphChange();
    } catch (err) {
      setTopologyError(err instanceof Error ? err.message : "Unable to update relationship");
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelectedRelationship() {
    if (!accessToken || !selectedRelationship) {
      return;
    }
    const confirmed = await confirmAction({
      title: "Delete link",
      message: `Delete the "${selectedRelationship.relationship_type}" link between these devices?`,
      detail: "The devices themselves are not affected.",
      confirmLabel: "Delete link",
    });
    if (!confirmed) {
      return;
    }
    setBusy(true);
    setTopologyError(null);
    try {
      await api.deleteRelationship(accessToken, selectedRelationship.id);
      setLiveGraph((current) => ({
        ...current,
        relationships: current.relationships.filter((relationship) => relationship.id !== selectedRelationship.id),
      }));
      setSelectedRelationshipId(null);
      void onGraphChange();
    } catch (err) {
      setTopologyError(err instanceof Error ? err.message : "Unable to delete relationship");
    } finally {
      setBusy(false);
    }
  }

  function fitTopology() {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    fitClearOfControls(cy);
  }

  function applyPositions(positions: Record<string, { x: number; y: number }>) {
    layoutPositionsRef.current = sanitizeTopologyLayoutPositions(positions);
    window.localStorage.setItem(savedTopologyLayoutKey(userId), JSON.stringify(layoutPositionsRef.current));
    writeSavedTopologyLayoutMeta(userId, { savedAt: Date.now() });
    cyRef.current?.batch(() => {
      cyRef.current?.$("node.device").forEach((node) => {
        const position = layoutPositionsRef.current[node.id()];
        if (position) node.position({ ...position });
      });
    });
    serverSaveLayoutRef.current(layoutPositionsRef.current, true);
    refreshOverlayNodes();
  }

  function groupGateway(name: string, view: typeof preset | null = preset) {
    if (view) return null;
    return groups.find((group) => group.name === name || group.display_name === name)?.gateway ?? null;
  }

  function presetBoxCount(key: PresetKey) {
    const active = liveGraph.devices.filter((device) => device.status !== "disabled");
    return new Set(Object.values(snapshotPreset(key, active, sites, groups, liveStatusByDeviceId)?.labels ?? {})).size;
  }

  function arrangeGroups(key?: PresetKey) {
    const cy = cyRef.current;
    if (!cy || (!key && !preset && visibleGroupNames.length < 2)) return;
    if (key === "hierarchy" && preset?.original) {
      restoreOriginalMap(cy, preset.original);
      return;
    }
    persistCurrentTopologyLayout(cy, userId, layoutPositionsRef);
    const before = layoutPositionsRef.current;
    const original = preset ? preset.original
      : { positions: before, groups: groupDisplayPrefs, hiddenGroupNames: [...hiddenGroupNames], showGroupZones };
    // Without a key this is Auto-arrange, which sorts devices into the current preset again.
    const snapshot = snapshotPreset(key ?? preset?.key ?? "hierarchy", liveGraph.devices, sites, groups, liveStatusByDeviceId);
    const nextPreset = snapshot && { ...snapshot, original };
    const nextGraph = presetGraph(liveGraph, nextPreset);
    const onMap = new Set(filteredGraph.devices.map((device) => device.id));
    const shown = nextGraph.devices.filter((d) => key ? d.status !== "disabled" : onMap.has(d.id));
    if (!shown.length) return;
    const { positions, devicesPerRow } = arrangeTopologyGroups({
      devices: nextGraph.devices,
      visibleDeviceIds: new Set(shown.map((device) => device.id)),
      relationships: liveGraph.relationships,
      positions: before,
      hitSize: (device) => Number(cy.$id(`device-${device.id}`).data("hitSize")) || undefined,
      groupStyle: (name) => {
        const pref = groupDisplayPrefs[name] ?? DEFAULT_GROUP_DISPLAY;
        return { spacingScale: Math.max(0.8, Math.min(2.2, pref.spacingScalePercent / 100)), radial: !key && pref.layoutShape === "radial", gateway: groupGateway(name, nextPreset ?? null), perRow: !key && pref.perRowChosen ? pref.maxDevicesPerRow : undefined };
      },
      aspect: mapArea(cy).width / mapArea(cy).height,
    });
    const undo = { positions: before, zoom: cy.zoom(), pan: { ...cy.pan() }, groupPrefs: groupDisplayPrefs,
      view: key || preset ? { preset, hiddenGroupNames, chosenDisplayGroup, showGroupZones } : undefined,
      change: key && key !== "hierarchy" ? { key: `view:${key}`, label: `Arranged by ${presets[key]}` } : undefined,
    };
    if (key) {
      flushSync(() => {
        setPreset(nextPreset);
        setHiddenGroupNames(new Set());
        setChosenDisplayGroup(ALL_GROUPS);
        setShowGroupZones(true);
      });
    } else if (preset) {
      flushSync(() => setPreset(nextPreset));
    }
    applyPositions(positions);
    setGroupDisplayPrefs((current) => ({
      ...current,
      ...Object.fromEntries(Object.entries(devicesPerRow)
        .filter(([name, perRow]) => key || (current[name] ?? DEFAULT_GROUP_DISPLAY).maxDevicesPerRow !== perRow)
        .map(([name, perRow]) => [name, { ...DEFAULT_GROUP_DISPLAY, ...current[name], ...(key && { layoutShape: "grid" as const, perRowChosen: undefined }), maxDevicesPerRow: perRow }])),
    }));
    flushSync(() => setArrangeUndo(undo));
    fitClearOfControls(cy);
  }

  function restoreOriginalMap(cy: Core, original: NonNullable<NonNullable<typeof preset>["original"]>) {
    persistCurrentTopologyLayout(cy, userId, layoutPositionsRef);
    const undo = { positions: layoutPositionsRef.current, zoom: cy.zoom(), pan: { ...cy.pan() }, groupPrefs: groupDisplayPrefs,
      view: { preset, hiddenGroupNames, chosenDisplayGroup, showGroupZones },
      change: { key: "view:hierarchy", label: "Your own map is back" },
    };
    // Set first, so the redraw gives devices added since then a place of their own.
    layoutPositionsRef.current = original.positions;
    flushSync(() => {
      setPreset(undefined);
      setGroupDisplayPrefs(original.groups);
      setHiddenGroupNames(new Set(original.hiddenGroupNames));
      setChosenDisplayGroup(ALL_GROUPS);
      setShowGroupZones(original.showGroupZones);
    });
    applyPositions(original.positions);
    flushSync(() => setArrangeUndo(undo));
    fitClearOfControls(cy);
  }

  function undoArrangeGroups() {
    if (!arrangeUndo) return;
    flushSync(() => {
      setGroupDisplayPrefs(arrangeUndo.groupPrefs);
      const view = arrangeUndo.view;
      if (view) {
        setPreset(view.preset);
        setHiddenGroupNames(view.hiddenGroupNames);
        setChosenDisplayGroup(view.chosenDisplayGroup);
        setShowGroupZones(view.showGroupZones);
      }
    });
    applyPositions(arrangeUndo.positions);
    cyRef.current?.viewport({ zoom: arrangeUndo.zoom, pan: arrangeUndo.pan });
    setArrangeUndo(null);
  }

  function resetLayout() {
    clearSavedTopologyLayout(userId);
    layoutPositionsRef.current = {};
    serverSaveLayoutRef.current({}, true);
    fitOnNextRenderRef.current = true;
    skipPersistOnNextRenderRef.current = true;
    setActiveSavedLayoutId(null);
    setLayoutRevision((current) => current + 1);
  }


  function computeRadialPositions(
    groupDevices: typeof filteredGraph.devices,
    cx: number,
    cy_: number,
    spacingScalePercent: number,
    numRings: number,
  ): Array<{ id: string; x: number; y: number }> {
    const spacingScale = Math.max(0.8, Math.min(2.2, spacingScalePercent / 100));
    const nodeSpacing = Math.round(130 * spacingScale);
    const ringGap = Math.round(110 * spacingScale);
    const n = groupDevices.length;
    if (n === 0) return [];
    if (n === 1) return [{ id: `device-${groupDevices[0].id}`, x: Math.round(cx), y: Math.round(cy_) }];

    const rings = Math.max(1, Math.min(numRings, n));

    // Distribute devices across rings proportionally to ring index+1 (approximates circumference)
    const totalWeight = (rings * (rings + 1)) / 2;
    const ringCapacities: number[] = [];
    let assigned = 0;
    for (let r = 0; r < rings; r++) {
      const cap = r === rings - 1
        ? n - assigned
        : Math.max(1, Math.round(n * (r + 1) / totalWeight));
      ringCapacities.push(cap);
      assigned += cap;
    }

    const finalPositions: Array<{ id: string; x: number; y: number }> = [];
    let deviceIdx = 0;
    for (let ringIdx = 0; ringIdx < rings; ringIdx++) {
      const count = ringCapacities[ringIdx];
      // Radius: first ring sized so arc spacing ≈ nodeSpacing; subsequent rings spaced by ringGap
      const firstRingRadius = Math.max(100, Math.round((ringCapacities[0] * nodeSpacing) / (2 * Math.PI)));
      const radius = firstRingRadius + ringIdx * ringGap;
      for (let i = 0; i < count && deviceIdx < n; i++, deviceIdx++) {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / count;
        finalPositions.push({
          id: `device-${groupDevices[deviceIdx].id}`,
          x: Math.round(cx + radius * Math.cos(angle)),
          y: Math.round(cy_ + radius * Math.sin(angle)),
        });
      }
    }
    return finalPositions;
  }

  /** Whether a group still stands exactly as its links laid it out, so nobody has placed its devices by hand. */
  function standsAsArranged(devices: Device[], current: Array<{ x: number; y: number }>, display: GroupDisplayPref, gateway: string | null) {
    const widths = Array.from({ length: MAX_DEVICES_PER_ROW - MIN_DEVICES_PER_ROW + 1 }, (_, index) => MIN_DEVICES_PER_ROW + index);
    const ways = widths.flatMap((perRow) => [[false, false], [true, false], [false, true], [true, true]].map(([mirrored, exact]) => ({ perRow, mirrored, exact })));
    return ways.some(({ perRow, mirrored, exact }) => {
      const places = layoutGroupDevices({ devices, relationships: liveGraph.relationships, perRow, spacingScale: spacingScaleOf(display), gateway, mirrored, exact });
      const offsets = devices.map((device, index) => {
        const place = places.get(`device-${device.id}`)!;
        return { x: current[index].x - place.x, y: current[index].y - place.y };
      });
      return offsets.every((offset) => Math.abs(offset.x - offsets[0].x) <= 4 && Math.abs(offset.y - offsets[0].y) <= 4);
    });
  }

  /** Applies new spacing and devices per row without re-sorting devices that were placed by hand. */
  function respaceGroups(names: string[], displayOf: (name: string) => GroupDisplayPref, exact = false) {
    layoutGroups(names, displayOf, (name) => {
      const from = groupDisplay(name);
      const to = displayOf(name);
      const refilled = from.layoutShape === "radial" ? (from.maxRings ?? 1) !== (to.maxRings ?? 1) : from.maxDevicesPerRow !== to.maxDevicesPerRow;
      if (!refilled) return "scale";
      return from.layoutShape === "radial" ? "arrange" : "wrap";
    }, exact);
  }

  /** Lays out the given groups where they stand. With All groups selected, groups move apart as they grow. */
  function layoutGroups(names: string[], displayOf: (name: string) => GroupDisplayPref, how: (name: string) => "arrange" | "straighten" | "scale" | "wrap" = () => "arrange", exact = false) {
    const cy = cyRef.current;
    if (!cy) return;
    persistCurrentTopologyLayout(cy, userId, layoutPositionsRef);
    const before = layoutPositionsRef.current;
    const next = { ...before };
    for (const name of names) {
      const groupDevices = filteredGraph.devices.filter((device) => device.topology_group === name);
      if (groupDevices.length === 0) continue;
      const display = displayOf(name);
      const current = groupDevices.map((device) => before[`device-${device.id}`] ?? { x: 0, y: 0 });
      const spacingScale = spacingScaleOf(display);
      const places = Object.fromEntries(groupDevices.map((device, index) => [`device-${device.id}`, current[index]]));
      const stands = groupDisplay(name);
      const mode = how(name);
      if (mode === "scale") {
        Object.assign(next, scaleGroup(places, spacingScale / spacingScaleOf(stands), display.layoutShape === "radial" ? "centre" : "top"));
        continue;
      }
      if (display.layoutShape === "radial") {
        const cx = current.reduce((sum, p) => sum + p.x, 0) / current.length;
        const middle = current.reduce((sum, p) => sum + p.y, 0) / current.length;
        for (const { id, x, y } of computeRadialPositions(groupDevices, cx, middle, display.spacingScalePercent, display.maxRings ?? 1)) next[id] = { x, y };
        continue;
      }
      const pitch = { cellX: CELL_X * spacingScale, cellY: CELL_Y * spacingScale };
      if (mode === "straighten") {
        Object.assign(next, straightenRows(places, pitch));
        continue;
      }
      if (mode === "wrap" && !standsAsArranged(groupDevices, current, stands, groupGateway(name))) {
        Object.assign(next, wrapRows(places, { ...pitch, readY: CELL_Y * spacingScaleOf(stands), perRow: display.maxDevicesPerRow }));
        continue;
      }
      const centreX = (Math.min(...current.map((p) => p.x)) + Math.max(...current.map((p) => p.x))) / 2;
      const top = Math.min(...current.map((p) => p.y));
      const arranged = layoutGroupDevices({
        devices: groupDevices,
        relationships: liveGraph.relationships,
        perRow: display.maxDevicesPerRow,
        spacingScale,
        gateway: groupGateway(name),
        exact: exact || display.perRowChosen,
      });
      const xs = [...arranged.values()].map((place) => place.x);
      const middle = (Math.min(...xs) + Math.max(...xs)) / 2;
      for (const [id, place] of arranged) next[id] = { x: Math.round(centreX + place.x - middle), y: Math.round(top + place.y) };
    }
    applyPositions(spaceOut(cy, before, next, exact));
  }

  /** With All groups selected the gaps are kept; one group only moves the others if it would cover them. */
  function spaceOut(cy: Core, before: Record<string, { x: number; y: number }>, after: Record<string, { x: number; y: number }>, reshaped = false) {
    const move = {
      devices: canvasGraph.devices,
      before,
      after,
      hitSize: (device: Device) => Number(cy.$id(`device-${device.id}`).data("hitSize")) || undefined,
    };
    if (reshaped && !allGroupsSelected) return placeReshapedGroup({ ...move, group: selectedGroupForDisplay, relationships: liveGraph.relationships });
    return allGroupsSelected || groupsCollide(move) ? keepGroupsApart(move) : after;
  }

  /** Runs a Display change that can be undone, one Undo for each run of the same change to the same groups. */
  function changeDisplay(change: string, run: () => void) {
    const cy = cyRef.current;
    if (!cy) {
      run();
      return;
    }
    persistCurrentTopologyLayout(cy, userId, layoutPositionsRef);
    const key = `${selectedGroupForDisplay}:${change}`;
    const undo = arrangeUndo?.change?.key === key
      ? arrangeUndo
      : { positions: layoutPositionsRef.current, zoom: cy.zoom(), pan: { ...cy.pan() }, groupPrefs: groupDisplayPrefs, change: { key, label: allGroupsSelected ? "All groups changed" : `${selectedGroupForDisplay} changed` } };
    run();
    setArrangeUndo(undo);
  }

  function saveGroupDisplay(displayOf: (name: string) => GroupDisplayPref) {
    setGroupDisplayPrefs((current) => ({ ...current, ...Object.fromEntries(displayGroups.map((name) => [name, displayOf(name)])) }));
  }

  function autoArrangeSelected() {
    if (allGroupsSelected || (preset && visibleGroupNames.length < 2)) {
      arrangeGroups();
      return;
    }
    changeDisplay("arrange", () => layoutGroups(displayGroups, groupDisplay, undefined, true));
  }

  function changeLayoutShape(shape: GroupLayoutShape) {
    // Arrange first so the preference-driven Cytoscape rebuild reads the new
    // positions instead of briefly restoring the previous layout geometry.
    const displayOf = (name: string) => ({ ...groupDisplay(name), layoutShape: shape });
    changeDisplay("shape", () => {
      layoutGroups(displayGroups, displayOf, (name) => (shape === "grid" && groupDisplay(name).layoutShape !== "radial" ? "straighten" : "arrange"));
      saveGroupDisplay(displayOf);
    });
  }

  function toggleGroupVisibility(groupName: string) {
    setHiddenGroupNames((prev) => {
      const next = new Set(prev);
      if (next.has(groupName)) next.delete(groupName);
      else next.add(groupName);
      return next;
    });
  }

  function resetSelectedGroup() {
    const cy = cyRef.current;
    const names = new Set(displayGroups);
    const groupDevices = filteredGraph.devices.filter((device) => names.has(device.topology_group));
    if (cy) persistCurrentTopologyLayout(cy, userId, layoutPositionsRef);
    const before = layoutPositionsRef.current;
    const nextPositions = { ...before };
    // Preserve each group box's current canvas position as an anchor so reset
    // only re-flows the icons inside the box, not the box itself.
    if (cy) {
      for (const name of names) {
        const gId = groupId(name);
        const groupNode = cy.$id(gId);
        if (groupNode.length === 0) continue;
        const bb = groupNode.boundingBox({});
        const devYs = groupDevices
          .filter((device) => device.topology_group === name)
          .map((device) => cy.$id(`device-${device.id}`))
          .filter((n) => n.length > 0)
          .map((n) => n.position().y);
        const topY = devYs.length > 0 ? Math.min(...devYs) : (bb.y1 + bb.y2) / 2;
        nextPositions[gId] = { x: (bb.x1 + bb.x2) / 2, y: topY };
      }
    }
    for (const device of groupDevices) {
      delete nextPositions[`device-${device.id}`];
    }
    if (allGroupsSelected && cy) {
      const reflowed = { ...before, ...buildDiagramLayout(filteredGraph, nextPositions, { groupOptions }).positions };
      changeDisplay("reset", () => applyPositions(spaceOut(cy, before, reflowed)));
      return;
    }
    changeDisplay("reset", () => {
      const sanitizedPositions = sanitizeTopologyLayoutPositions(nextPositions);
      layoutPositionsRef.current = sanitizedPositions;
      window.localStorage.setItem(savedTopologyLayoutKey(userId), JSON.stringify(sanitizedPositions));
      writeSavedTopologyLayoutMeta(userId, { savedAt: Date.now() });
      serverSaveLayoutRef.current(sanitizedPositions, true);
      skipPersistOnNextRenderRef.current = true;
      setLayoutRevision((c) => c + 1);
    });
  }

  // --- Callbacks handed to the extracted child components. Children never see
  // --- the cytoscape instance; canvas side effects all happen here.

  function handleDeviceHover(deviceId: number, hovered: boolean) {
    setPanelHoveredDeviceId(hovered ? deviceId : null);
    const edges = cyRef.current?.getElementById(`device-${deviceId}`)?.connectedEdges();
    if (hovered) edges?.addClass("panel-hover");
    else edges?.removeClass("panel-hover");
  }

  function handleRelationshipHover(relationshipId: number, hovered: boolean) {
    const edge = cyRef.current?.getElementById(`relationship-${relationshipId}`);
    if (hovered) {
      edge?.addClass("panel-hover");
      edge?.connectedNodes().addClass("panel-hover");
    } else {
      edge?.removeClass("panel-hover");
      edge?.connectedNodes().removeClass("panel-hover");
    }
  }

  function handleGroupHover(groupName: string, hovered: boolean) {
    const cy = cyRef.current;
    if (!cy) return;
    if (hovered) {
      cy.getElementById(groupId(groupName)).addClass("panel-hover");
      cy.nodes(`[topology_group = "${groupName}"]`).addClass("panel-hover");
    } else {
      cy.getElementById(groupId(groupName)).removeClass("panel-hover");
      cy.nodes(`[topology_group = "${groupName}"]`).removeClass("panel-hover");
    }
  }

  function resetDisplaySliders() {
    const defaultsFor = (name: string): GroupDisplayPref => ({
      ...DEFAULT_GROUP_DISPLAY,
      labelFontSize: DEFAULT_NODE_LABEL_FONT_SIZE,
      ...(groupDisplay(name).layoutShape === "radial" ? { layoutShape: "radial" as const, maxRings: 1 } : {}),
    });
    const respaced = displayGroups.filter((name) => {
      const display = groupDisplay(name);
      return display.spacingScalePercent !== DEFAULT_GROUP_DISPLAY.spacingScalePercent
        || display.maxDevicesPerRow !== DEFAULT_GROUP_DISPLAY.maxDevicesPerRow
        || (display.layoutShape === "radial" && display.maxRings !== 1);
    });
    changeDisplay("defaults", () => {
      if (respaced.length > 0) respaceGroups(respaced, defaultsFor);
      saveGroupDisplay(defaultsFor);
    });
    setGroupZoneOpacityPercent(DEFAULT_GROUP_ZONE_OPACITY_PERCENT);
    handleEdgeLabelSizeChange(DEFAULT_EDGE_LABEL_FONT_SIZE);
  }

  function setGroupPref(patch: Partial<GroupDisplayPref>) {
    changeDisplay(Object.keys(patch).join(), () => saveGroupDisplay((name) => ({ ...groupDisplay(name), ...patch })));
  }

  function applySpacingChange(newSpacingPercent: number) {
    const displayOf = (name: string) => ({ ...groupDisplay(name), spacingScalePercent: newSpacingPercent });
    changeDisplay("spacing", () => {
      respaceGroups(displayGroups, displayOf);
      saveGroupDisplay(displayOf);
    });
  }

  function applyMaxPerRowChange(value: number) {
    const displayOf = (name: string) => ({ ...groupDisplay(name), maxDevicesPerRow: value, perRowChosen: !allGroupsSelected || undefined });
    const cy = cyRef.current;
    const names = new Set(displayGroups);
    const shownIds = filteredGraph.devices.filter((device) => names.has(device.topology_group ?? "Ungrouped") && cy?.$id(`device-${device.id}`).nonempty()).map((device) => device.id);
    const wasInView = cy !== null && inView(cy, shownIds);
    flushSync(() => changeDisplay("per row", () => {
      respaceGroups(displayGroups.filter((name) => groupDisplay(name).layoutShape !== "radial"), displayOf, true);
      saveGroupDisplay(displayOf);
    }));
    if (cy && wasInView && !inView(cy, shownIds)) fitClearOfControls(cy);
  }

  function applyMaxRingsChange(value: number) {
    const displayOf = (name: string) => ({ ...groupDisplay(name), maxRings: value });
    changeDisplay("rings", () => {
      layoutGroups(displayGroups.filter((name) => groupDisplay(name).layoutShape === "radial"), displayOf);
      saveGroupDisplay(displayOf);
    });
  }

  function handleEdgeLabelSizeChange(size: number) {
    setEdgeLabelFontSize(size);
    try { localStorage.setItem(`netmap.edge-label-size.${userId}`, String(size)); } catch {}
    if (cyRef.current) cyRef.current.$("edge").style("font-size", size);
  }

  return (
    <section className="topology-layout" id="topology">
      <div className="topology-workspace-frame nm-app-panel">
      <TopologyToolbar
        sites={sites}
        selectedSiteId={selectedSiteId}
        statusCounts={topoStatusCounts}
        canWrite={canWrite}
        canManageDiscovery={canManageDiscovery}
        totalDeviceCount={liveGraph.devices.length}
        showNodeIcons={showNodeIcons}
        showNodeLabels={showNodeLabels}
        showGroupZones={showGroupZones}
        allGroupNames={allGroupNames}
        visibleGroupNames={visibleGroupNames}
        groupDeviceCounts={groupDeviceCounts}
        hiddenGroupNames={hiddenGroupNames}
        selectedGroupForDisplay={selectedGroupForDisplay}
        activeGroupDisplay={activeGroupDisplay}
        mixedGroupDisplay={mixedGroupDisplay}
        displaySlidersAtDefault={displaySlidersAtDefault}
        groupZoneOpacityPercent={groupZoneOpacityPercent}
        nodeLabelFontSize={nodeLabelFontSize}
        edgeLabelFontSize={edgeLabelFontSize}
        devices={filteredGraph.devices}
        onSiteChange={setSelectedSiteId}
        onFit={fitTopology}
        onResetLayout={resetLayout}
        onExportPng={() => { if (cyRef.current) exportTopologyPng(cyRef.current, edgeLabelFontSize); }}
        onExportSvg={() => { if (cyRef.current) exportTopologySvg(cyRef.current); }}
        onExportPdf={() => { if (cyRef.current) exportTopologyPdf(cyRef.current, edgeLabelFontSize); }}
        onShowNodeIconsChange={setShowNodeIcons}
        onShowGroupZonesChange={setShowGroupZones}
        onShowNodeLabelsChange={setShowNodeLabels}
        onToggleGroupVisibility={toggleGroupVisibility}
        onShowAllGroups={() => setHiddenGroupNames(new Set())}
        onHideAllGroups={() => setHiddenGroupNames(new Set(allGroupNames))}
        onSelectGroupForDisplay={setChosenDisplayGroup}
        onSetGroupPref={setGroupPref}
        onLayoutShapeChange={changeLayoutShape}
        onAutoArrange={autoArrangeSelected}
        onResetGroup={resetSelectedGroup}
        onResetDisplaySliders={resetDisplaySliders}
        onSpacingChange={applySpacingChange}
        onMaxPerRowChange={applyMaxPerRowChange}
        onMaxRingsChange={applyMaxRingsChange}
        onZoneOpacityChange={setGroupZoneOpacityPercent}
        onEdgeLabelSizeChange={handleEdgeLabelSizeChange}
        onAddDevice={() => setShowDeviceForm(true)}
        onScan={() => setShowScanModal(true)}
        onAddLink={() => setShowRelationshipForm(true)}
        linkMode={linkMode}
        onToggleLinkMode={() => toggleLinkMode()}
      />
      {topologyError && <div className="form-error">{topologyError}</div>}
      <div className={showDetailsPanel ? "topology-content details-open" : "topology-content"}>
        <div className={`graph-surface${linkMode ? " is-link-mode" : ""}`}>
          <TopologyCanvasControls
            devices={filteredGraph.devices}
            pathMode={pathMode}
            onFit={fitTopology}
            onLocateDevice={locateDevice}
            onTogglePathMode={togglePathMode}
            onOpenLayouts={() => setShowLayoutsModal(true)}
            view={preset?.key ?? "hierarchy"}
            viewBoxCount={presetBoxCount}
            onChooseView={(key) => { if (key !== (preset?.key ?? "hierarchy")) arrangeGroups(key); }}
          />
          <EntityList
            devices={filteredGraph.devices}
            relationships={filteredGraph.relationships}
            allDevices={liveGraph.devices}
            allGroupNames={allGroupNames}
            groupDeviceCounts={groupDeviceCounts}
            hiddenGroupNames={hiddenGroupNames}
            liveStatusByDeviceId={liveStatusByDeviceId}
            selectedDeviceId={selectedDeviceId}
            selectedRelationshipId={selectedRelationshipId}
            onSelectDevice={(deviceId) => { setSelectedDeviceId(deviceId); setSelectedRelationshipId(null); }}
            onSelectRelationship={(relationshipId) => { setSelectedRelationshipId(relationshipId); setSelectedDeviceId(null); }}
            onToggleGroupVisibility={toggleGroupVisibility}
            onDeviceHover={handleDeviceHover}
            onRelationshipHover={handleRelationshipHover}
            onGroupHover={handleGroupHover}
          />
          <div className="graph-canvas" ref={containerRef} />
          <div className="topology-overlay-layer">
            {overlayGroups.map((group) => (
              <div
                key={`group-label-${group.id}`}
                className={`topology-group-header${group.above ? " is-above" : ""}`}
                data-group-kind={group.kind}
                style={{ left: `${group.x}px`, top: `${group.y}px`, width: `${group.width}px` }}
              >
                <span className="topology-group-header__identity">
                  {group.kind === "cloud" ? <Cloud size={14} aria-hidden="true" /> : <Network size={14} aria-hidden="true" />}
                  <span>{group.label}</span>
                </span>
                <span className="topology-group-header__counts">
                  {group.down > 0 && <span className="nm-pill nm-pill--offline">{group.down}<span> down</span></span>}
                  <span className={`topology-group-header__count${group.online === 0 ? " is-empty" : ""}`}>
                    <span aria-hidden="true" />
                    {group.online}
                  </span>
                </span>
              </div>
            ))}
            {overlayLinks.map((link) => (
              <div
                key={`link-label-${link.id}`}
                className="topology-link-label"
                style={{
                  left: `${link.x}px`,
                  top: `${link.y}px`,
                  "--topology-link-zoom": Math.max(0.55, Math.min(2, cyZoom)),
                  // Link labels are HTML overlay nodes, not cytoscape-drawn
                  // labels, so the toolbar's "Link labels" slider has to reach
                  // them here — the cytoscape stylesheet only affects export.
                  "--topology-link-font-size": `${edgeLabelFontSize}px`,
                } as CSSProperties}
              >
                <span>{link.label}</span>
                {link.speed && <strong>{link.speed}</strong>}
              </div>
            ))}
            {overlayNodes.map((node) => (
              <button
                key={`overlay-${node.id}`}
                type="button"
                className={`topology-overlay-node status-${node.status}${node.down ? " is-down" : ""}${selectedDeviceId === node.id ? " selected" : ""}${panelHoveredDeviceId === node.id ? " panel-glow" : ""}${canvasHoveredDeviceId === node.id ? " canvas-hover" : ""}${linkSource?.deviceId === node.id && selectedDeviceId !== node.id ? " selected" : ""}${flashDeviceId === node.id ? " search-flash" : ""}${recentlyChangedIds.has(node.id) ? " status-changed" : ""}${pathNodeIds !== null ? (pathNodeIds.has(node.id) ? " path-glow" : " path-dimmed") : ""}`}
                style={{
                  left: `${node.x}px`,
                  top: `${node.y}px`,
                  "--topology-device-zoom": Math.max(0.15, Math.min(8, cyZoom)),
                } as CSSProperties}
                onClick={() => {
                  setSelectedDeviceId(node.id);
                  setSelectedRelationshipId(null);
                }}
                title={node.lines[0]}
              >
                {showNodeIcons && (
                  <span
                    className="topology-device-icon-frame"
                    style={{
                      "--topology-device-color": node.color,
                      "--topology-device-frame-size": `${Math.max(40, node.size + 14)}px`,
                    } as CSSProperties}
                  >
                    <svg viewBox="0 0 24 24" width={node.size} height={node.size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <g dangerouslySetInnerHTML={{ __html: deviceIconPath(node.icon) }} />
                    </svg>
                  </span>
                )}
                {showNodeLabels && cyZoom >= 0.35 && (
                  <span className="topology-overlay-label" style={{ fontSize: `${node.labelFontSize}px` }}>
                    {(cyZoom < 0.6 ? node.lines.slice(0, 1) : node.lines).map((line, index) => (
                      <span key={`${node.id}-line-${index}`}>
                        {cyZoom < 0.6 && line.length > 14 ? `${line.slice(0, 14)}…` : line}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            ))}
          </div>
          {filteredGraph.devices.length === 0 && <div className="empty-graph">No devices match the current view</div>}
          <MiniMap nodes={minimapNodes} extent={minimapExtent} onCenter={centerCanvasOn} />
          {pathMode && (
            <div className="topo-pathbar">
              {pathStartId !== null
                ? "Now click the destination device"
                : pathNodeIds !== null && pathNodeIds.size > 1
                  ? "Path highlighted — click another device to start a new path"
                  : "Path mode: click the first device"}
              <button type="button" className="nm-btn nm-btn--sm" onClick={togglePathMode}>Exit</button>
            </div>
          )}
          {linkMode && (
            <div className="topo-pathbar topo-linkbar">
              <span>{linkMessage ?? (linkSource ? `Now click the device to link to ${linkSource.label}` : "Link mode: click the first device")}</span>
              <div className="topo-linkbar-new" role="group" aria-label="New links">
                <span className="topo-linkbar-hint">New links</span>
                <LinkSpeedSelect className="nm-select" label="Speed for new links" value={linkDefaults.speed} onChange={(speed) => changeLinkDefaults({ speed })} />
                <span className="topo-linkbar-hint">Type</span>
                <input
                  className="nm-input"
                  aria-label="Type for new links"
                  maxLength={80}
                  value={linkDefaults.type}
                  onChange={(event) => changeLinkDefaults({ type: event.target.value })}
                  onBlur={() => { if (!linkDefaults.type.trim()) changeLinkDefaults({ type: "link" }); }}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur(); }}
                />
              </div>
              <button type="button" className="nm-btn nm-btn--sm" onClick={() => toggleLinkMode(false)}>Exit</button>
            </div>
          )}
          {linkMode && quickLink && quickRelationship && (
            <LinkQuickEdit
              key={quickLink.relationshipId}
              relationship={quickRelationship}
              sourceLabel={quickLink.sourceLabel}
              targetLabel={quickLink.targetLabel}
              point={{ x: quickLink.x, y: quickLink.y }}
              onSpeed={(mbps) => void updateQuickLink({ link_speed_mbps: mbps })}
              onType={(type) => void updateQuickLink({ relationship_type: type })}
              onUndo={() => void undoQuickLink()}
              onMore={openQuickLinkEditor}
              onClose={closeQuickLink}
            />
          )}
          {arrangeUndo && !linkMode && !pathMode && !removedLinks && (
            <div className="topo-pathbar" role="status">
              <span>{arrangeUndo.change?.label ?? "Groups arranged"}</span>
              <button type="button" className="nm-btn nm-btn--sm" onClick={undoArrangeGroups}>Undo</button>
              <button type="button" className="nm-btn nm-btn--sm nm-btn--ghost" onClick={() => setArrangeUndo(null)}>Dismiss</button>
            </div>
          )}
          {removedLinks && bulkSelectedIds.length < 2 && (
            <div className="topo-pathbar" role="status">
              <span>Removed <b>{removedLinks.length} link{removedLinks.length === 1 ? "" : "s"}</b></span>
              <button type="button" className="nm-btn nm-btn--sm" onClick={() => void undoUnlink()}>Undo</button>
              <button type="button" className="nm-btn nm-btn--sm nm-btn--ghost" onClick={() => setRemovedLinks(null)}>Dismiss</button>
            </div>
          )}
          {unlinkOpen && (
            <BulkUnlinkDialog
              deviceCount={bulkSelectedIds.length}
              betweenCount={linksForSelection(liveGraph.relationships, bulkSelectedIds, "between").length}
              touchingCount={bulkTouchingCount}
              busy={unlinkBusy}
              onScopeChange={previewUnlink}
              onConfirm={(scope) => void confirmUnlink(scope)}
              onCancel={closeUnlink}
            />
          )}
          {bulkSelectedIds.length >= 2 && (
            <div className="topo-bulkbar">
              <strong>{bulkSelectedIds.length} devices selected</strong>
              {canWrite && (
                <>
                  <select value={bulkGroupChoice} onChange={(e) => setBulkGroupChoice(e.target.value)}>
                    <option value="">Assign group…</option>
                    {groups.map((group) => (
                      <option key={group.id} value={String(group.id)}>{group.name}</option>
                    ))}
                  </select>
                  <select value={bulkSiteChoice} onChange={(e) => setBulkSiteChoice(e.target.value)}>
                    <option value="">Assign site…</option>
                    {sites.map((site) => (
                      <option key={site.id} value={String(site.id)}>{site.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="nm-btn nm-btn--sm nm-btn--primary"
                    disabled={bulkBusy || (!bulkGroupChoice && !bulkSiteChoice)}
                    onClick={() => void applyBulkAssignment()}
                  >
                    {bulkBusy ? "Applying…" : "Apply"}
                  </button>
                </>
              )}
              {canWrite && (
                <button
                  type="button"
                  className="nm-btn nm-btn--sm nm-btn--danger"
                  disabled={bulkTouchingCount === 0}
                  title={bulkTouchingCount === 0 ? "No links on these devices" : undefined}
                  onClick={openUnlink}
                >
                  Remove links…
                </button>
              )}
              <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={clearBulkSelection}>
                Clear
              </button>
            </div>
          )}
        </div>
        {showDetailsPanel && (
          <DetailsPanel
            accessToken={accessToken}
            canViewSecurity={canViewSecurity}
            canWrite={canWrite}
            selectedDevice={selectedDevice}
            selectedRelationship={selectedRelationship}
            allDevices={liveGraph.devices}
            busy={busy}
            deviceTypes={deviceTypeOptions}
            groups={groups}
            snmpProfiles={snmpProfiles}
            sites={sites}
            liveStatus={selectedDevice && livePingEnabled ? (liveStatusByDeviceId.get(selectedDevice.id) ?? null) : null}
            securityLoading={deviceSecurityLoading}
            securitySummary={deviceSecuritySummary}
            onGraphChange={onGraphChange}
            onDeleteDevice={deleteSelectedDevice}
            onCloneDevice={(device) => {
              setCloningDevice(device);
              setShowDeviceForm(true);
            }}
            onSubmitDevice={(payload) => selectedDevice ? updateDevice(selectedDevice.id, payload) : Promise.resolve()}
            onDeleteRelationship={() => void deleteSelectedRelationship()}
            onEditRelationship={() => setShowRelationshipEditForm(true)}
          />
        )}
      </div>
      </div>
      {showDeviceForm && accessToken && (
        <DeviceForm
          accessToken={accessToken}
          busy={busy}
          device={null}
          cloneSource={cloningDevice}
          deviceTypes={deviceTypeOptions}
          groups={groups}
          snmpProfiles={snmpProfiles}
          sites={sites}
          onCancel={() => {
            setShowDeviceForm(false);
            setCloningDevice(null);
          }}
          onSubmit={submitDevice}
        />
      )}
      {showRelationshipForm && (
        <RelationshipForm
          busy={busy}
          devices={liveGraph.devices}
          onCancel={() => setShowRelationshipForm(false)}
          onSubmit={submitRelationship}
        />
      )}
      {showRelationshipEditForm && selectedRelationship && (
        <RelationshipEditForm
          busy={busy}
          devices={liveGraph.devices}
          relationship={selectedRelationship}
          onCancel={() => setShowRelationshipEditForm(false)}
          onSubmit={updateSelectedRelationship}
        />
      )}
      {showScanModal && (
        <DiscoveryModal
          accessToken={accessToken}
          canImport={canWrite}
          onCancel={() => setShowScanModal(false)}
          onImported={async () => {
            setShowScanModal(false);
            await onGraphChange();
          }}
        />
      )}
      {showLayoutsModal && accessToken && (
        <LayoutsModal
          accessToken={accessToken}
          layouts={savedLayouts}
          getCurrentLayout={() => ({
            positions: sanitizeTopologyLayoutPositions(layoutPositionsRef.current),
            display_prefs: currentDisplayPrefsSnapshot(),
          })}
          onClose={() => setShowLayoutsModal(false)}
          onLoad={loadNamedLayout}
          onLayoutsChanged={refreshSavedLayouts}
        />
      )}
    </section>
  );
}

const MAP_MARGIN = 36;
/** Space above the top row of boxes for their titles. */
const TITLE_ROOM = 20;

/** The part of the canvas below the floating map controls and counters. */
function mapArea(cy: Core) {
  const surface = cy.container()?.parentElement;
  const surfaceTop = surface?.getBoundingClientRect().top ?? 0;
  const bottoms = [...(surface?.querySelectorAll(".topology-canvas-controls, .topo-entity-actions, .topo-pathbar") ?? [])]
    .map((element) => element.getBoundingClientRect().bottom - surfaceTop);
  const top = Math.max(0, ...bottoms) + 14 + TITLE_ROOM;
  return {
    top,
    width: Math.max(120, cy.width() - MAP_MARGIN * 2),
    height: Math.max(120, cy.height() - top - MAP_MARGIN),
  };
}

function inView(cy: Core, deviceIds: number[]) {
  const margin = 40 * cy.zoom();
  return deviceIds.every((id) => {
    const { x, y } = cy.$id(`device-${id}`).renderedPosition();
    return x >= margin && y >= margin && x <= cy.width() - margin && y <= cy.height() - margin;
  });
}

function fitClearOfControls(cy: Core) {
  const bounds = cy.elements().boundingBox();
  if (cy.elements().empty() || !(bounds.w > 0) || !(bounds.h > 0) || cy.width() === 0) return;
  const full = mapArea(cy);
  const counts = cy.scratch("titleCounts") as Map<string, { online: number; down: number }> | undefined;
  const zones = cy.$("node.zone").map((zone) => ({ label: String(zone.data("label") ?? ""), ...(counts?.get(zone.id()) ?? { online: 0, down: 0 }), box: zone.boundingBox() }));
  const viewFor = (area: ReturnType<typeof mapArea>) => {
    const view = (margins: number) => {
      const width = Math.max(120, area.width - margins * 2);
      const zoom = Math.max(cy.minZoom(), Math.min(cy.maxZoom(), width / bounds.w, area.height / bounds.h));
      return {
        zoom,
        pan: {
          x: MAP_MARGIN + area.width / 2 - ((bounds.x1 + bounds.x2) / 2) * zoom,
          y: area.top + area.height / 2 - ((bounds.y1 + bounds.y2) / 2) * zoom,
        },
      };
    };
    // Titles wider than their box must not run off the map either.
    const spill = ({ zoom, pan }: ReturnType<typeof view>) => Math.max(0, ...placeTitles(zones.map(({ box, ...zone }) => ({
      ...zone,
      x1: box.x1 * zoom + pan.x, x2: box.x2 * zoom + pan.x,
      y1: box.y1 * zoom + pan.y, y2: box.y2 * zoom + pan.y,
    })), []).map((title) => Math.max(8 - title.x, title.x + title.width + 8 - cy.width())));
    const full = view(0);
    let margins = 0;
    let fitted = full;
    for (let tries = 0; tries < 5; tries++) {
      const over = spill(fitted);
      if (over <= 0) return fitted;
      margins += over + 1;
      if (margins > area.width * 0.15) break;
      fitted = view(margins);
    }
    // On a phone the names can be wider than the screen: keep the map large instead.
    return full;
  };
  const best = viewFor(full);
  const miniMap = cy.container()?.parentElement?.querySelector<HTMLElement>(".topo-minimap");
  if (miniMap) {
    const covers = ({ zoom, pan }: typeof best) => cy.nodes().some((node) => {
      const box = node.boundingBox();
      return box.x2 * zoom + pan.x > miniMap.offsetLeft && box.y2 * zoom + pan.y > miniMap.offsetTop;
    });
    const clear = [
      viewFor({ ...full, width: Math.max(120, miniMap.offsetLeft - MAP_MARGIN - 12) }),
      viewFor({ ...full, height: Math.max(120, miniMap.offsetTop - full.top - 12) }),
    ].sort((a, b) => b.zoom - a.zoom)[0];
    if (covers(best) && clear.zoom >= best.zoom * 0.8) {
      cy.viewport(clear);
      return;
    }
  }
  cy.viewport(best);
}

/** Shallow row comparison so unchanged overlay geometry does not re-render the overlay layer. */
function sameOverlayRows<T extends object>(current: readonly T[], next: readonly T[]): boolean {
  if (current.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    const before = current[index] as Record<string, unknown>;
    const after = next[index] as Record<string, unknown>;
    for (const key of Object.keys(after)) {
      const a = before[key];
      const b = after[key];
      if (a === b) continue;
      if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i])) continue;
      return false;
    }
  }
  return true;
}
