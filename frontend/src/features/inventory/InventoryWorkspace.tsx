import { useState, useEffect, useMemo, useCallback, useContext, useRef, type CSSProperties } from "react";
import { monitoredHostname } from "../../utils/monitorTarget";
import "./inventory.css";
import { PhoneDevices } from "../phone/PhoneDevices";
import { goPhoneBack, readPhoneFilters, readPhonePage } from "../phone/phoneNavigation";
import { InventoryDetailsPanel } from "./InventoryDetailsPanel";
import { CloudAssetsPanel } from "./CloudAssetsPanel";
import { useInventoryTableColumns } from "./useInventoryTableColumns";
import { InventoryTableFrame, InventoryColumnHeading, InventoryPagination } from "./InventoryTableFrame";
import { ObservationsAlert } from "../../components/ObservationsAlert";
import {
  INVENTORY_VIEW_CHANGE_EVENT,
  clearCloudAssetReturn,
  navigateToInventoryView,
  readCloudAssetReturn,
  readInventoryViewFromLocation,
  type InventoryViewId,
} from "./inventoryNavigation";
import { useConfirm } from "../../components/ConfirmDialog";
import { useToast } from "../../components/Toast";
import { Search, Star, ChevronDown, Pencil, PieChart, Plus, Radar, SlidersHorizontal, Upload, X } from "lucide-react";
import { IconServer, IconWifi, IconWifiOff, IconTopologyRing } from "@tabler/icons-react";
import {
  api,
  type Device, type DevicePayload, type DeviceStatus, type DeviceLiveStatus,
  type DeviceMonitorSummary,
  type TopologyGraph, type TopologyGroup, type Site, type DeviceIcon,
  type DeviceSecurityEventSummary, type SnmpProfile,
} from "../../api/client";
import { deviceTypeIconMap, iconLabel } from "../../icons";
import type { AppRoute } from "../../routes";
import { compareGroupLabels } from "../../utils/sort";
import { deviceLabel, statusColor, formatDeviceTypeLabel } from "../../utils/format";
import { isDeviceMonitoringPaused } from "../../utils/device";
import { deviceHealth, deviceHealthLabel, type DeviceHealth } from "../../utils/deviceHealth";
import { deviceTypeChipFor, groupChipFor, siteChipFor, resolveEntityColor } from "../../utils/entityColor";
import { EntityChip, EntityChipEmpty } from "../../components/EntityChip";
import { SwatchSelect, type SwatchOption } from "../../components/SwatchSelect";
import { ToolbarMenuItem, ToolbarPopover } from "../../components/ToolbarMenu";
import {
  INV_COL_COUNT, INV_COL_WIDTHS_KEY, INV_MIN_COL_WIDTH,
  invGridTemplate, loadInvColWidths,
} from "../../utils/inventoryColumns";
import { ipSortKey } from "../../utils/ip";
import { compareDevices } from "../../utils/sort";
import { TopbarNoteCtx } from "../../context";
import { DashStat } from "../../components/DashStat";
import { InsightPanel } from "../../components/InsightPanel";
import { CountUp, DonutChart } from "../../components/Charts";
import { DeviceTypeIcon } from "../../components/DeviceTypeIcon";
import { DeviceDetails } from "../devices/DeviceDetails";
import { DeviceForm } from "../devices/DeviceForm";
import { createDeviceWithReservationConfirmation } from "../devices/createDevice";
import { DiscoveryModal } from "../topology/DiscoveryModal";
import { DeviceImportModal } from "../devices/DeviceImportModal";
import { useDeviceTypes } from "../../hooks/useDeviceTypes";
import { useMediaQuery } from "../../hooks/useMediaQuery";

const INVENTORY_PAGE_SIZE_KEY = "netmap.inventory.pageSize";
const INVENTORY_PAGE_SIZE_MIGRATION_KEY = "netmap.inventory.pageSizeDefault25";
const INVENTORY_SORT_KEY = "netmap.inventory.sort";
const INVENTORY_SORT_COLUMNS = ["device", "ip", "type", "os", "status", "latency", "group", "location"];

function readInventorySort(): { key: string; dir: "asc" | "desc" } {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(INVENTORY_SORT_KEY) ?? "null");
    if (saved && typeof saved === "object") {
      const { key, dir } = saved as { key?: unknown; dir?: unknown };
      if (typeof key === "string" && INVENTORY_SORT_COLUMNS.includes(key) && (dir === "asc" || dir === "desc")) return { key, dir };
    }
  } catch {
    return { key: "device", dir: "asc" };
  }
  return { key: "device", dir: "asc" };
}
type InventoryStatusFilter = "all" | "online" | "offline" | "warning" | "unknown" | "disabled" | "paused";

const INVENTORY_STATUS_FILTER_OPTIONS: SwatchOption[] = [
  { value: "all", label: "All statuses" },
  { value: "online", label: "Online", color: "#2d9d78" },
  { value: "offline", label: "Offline", color: "#d94b4b" },
  { value: "warning", label: "Warning", color: "#d4912c" },
  { value: "unknown", label: "Unknown", color: "#7a8fa0" },
  { value: "paused", label: "Paused", color: "#7a8fa0" },
  { value: "disabled", label: "Disabled", color: "#5d6b7a" },
];

function ipTitle(device: Device) {
  const hostname = monitoredHostname(device);
  if (!hostname) return device.ip_address || undefined;
  if (device.monitor_resolution_error) return `Monitored by ${hostname}, lookup failed`;
  return `Monitored by ${hostname}${device.monitor_resolved_ip ? `, currently ${device.monitor_resolved_ip}` : ""}`;
}

function readPhoneDevice(): number | null {
  const page = readPhonePage();
  return page.id === "device" || page.id === "activity" ? page.deviceId : null;
}

export function InventoryWorkspace({
  accessToken,
  canViewSecurity,
  canWrite,
  canWriteIpam,
  canManageDiscovery,
  favouriteIds,
  graph,
  livePingEnabled,
  onDeviceChange,
  onDevicesRemove,
  onGraphChange,
  onNavigate,
  onObservationActioned,
  onToggleFavourite,
  openObservationCount,
}: {
  accessToken: string;
  canViewSecurity: boolean;
  canWrite: boolean;
  canWriteIpam: boolean;
  canManageDiscovery: boolean;
  favouriteIds: Set<number>;
  graph: TopologyGraph;
  livePingEnabled: boolean;
  onDeviceChange: (device: Device) => void;
  onDevicesRemove: (deviceIds: number[]) => void;
  onGraphChange: () => Promise<void>;
  onNavigate?: (route: AppRoute) => void;
  onObservationActioned?: () => void;
  onToggleFavourite: (deviceId: number) => void;
  openObservationCount?: number;
}) {
  const confirmAction = useConfirm();
  const toast = useToast();
  const deviceTypesQuery = useDeviceTypes(accessToken);
  const deviceTypeOptions = deviceTypesQuery.options;
  const phoneLayout = useMediaQuery("(max-width: 760px)");
  const [pickedDeviceId, setSelectedDeviceId] = useState<number | null>(null);
  const [phoneDeviceId, setPhoneDeviceId] = useState<number | null>(readPhoneDevice);
  const [inventoryView, setInventoryView] = useState<InventoryViewId>(() => readInventoryViewFromLocation());
  const phoneDevices = phoneLayout && inventoryView === "devices";
  const selectedDeviceId = phoneDevices ? phoneDeviceId : pickedDeviceId;
  const deviceWorkspaceRef = useRef<HTMLElement>(null);
  const pendingDeviceRef = useRef<number | null>(null);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<Set<number>>(new Set());
  const [selectedGroupFilter, setSelectedGroupFilter] = useState(() => readPhoneFilters().group ?? 'all');
  const [selectedSiteFilter, setSelectedSiteFilter] = useState('all');
  const [selectedTypeFilter, setSelectedTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<InventoryStatusFilter>(() => readPhoneFilters().down ? "offline" : "all");
  const [favouriteFilter, setFavouriteFilter] = useState(false);
  const activeFilterCount = [selectedGroupFilter !== "all", selectedSiteFilter !== "all", selectedTypeFilter !== "all", statusFilter !== "all", favouriteFilter].filter(Boolean).length;
  const menuFilterCount = activeFilterCount - (favouriteFilter ? 1 : 0);
  const bulkMode = canWrite && selectedDeviceIds.size > 0;
  const clearFilters = () => {
    setSelectedGroupFilter("all");
    setSelectedSiteFilter("all");
    setSelectedTypeFilter("all");
    setStatusFilter("all");
    setFavouriteFilter(false);
  };
  useEffect(() => {
    const linked = readPhoneFilters();
    if ((linked.group && linked.group !== selectedGroupFilter) || (linked.down && statusFilter !== "offline")) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.hash);
  }, [selectedGroupFilter, statusFilter]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersRef = useRef<HTMLDivElement | null>(null);
  const [bulkGroupId, setBulkGroupId] = useState('');
  const [bulkDeviceType, setBulkDeviceType] = useState('');
  const [bulkSiteId, setBulkSiteId] = useState('');
  const [groups, setGroups] = useState<TopologyGroup[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [snmpProfiles, setSnmpProfiles] = useState<SnmpProfile[]>([]);
  const [busy, setBusy] = useState(false);
  const [inventoryError, setInventoryError] = useState<string | null>(null);
  const [inventorySortKey, setInventorySortKey] = useState<string>(() => readInventorySort().key);
  const [inventorySortDir, setInventorySortDir] = useState<"asc" | "desc">(() => readInventorySort().dir);
  const [inventorySearch, setInventorySearch] = useState("");
  const [showDeviceForm, setShowDeviceForm] = useState(false);
  const [editingDevice, setEditingDevice] = useState(false);
  const [showScanModal, setShowScanModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [deviceSecuritySummary, setDeviceSecuritySummary] = useState<DeviceSecurityEventSummary | null>(null);
  const [deviceSecurityLoading, setDeviceSecurityLoading] = useState(false);
  const [selectedMonitorSummary, setSelectedMonitorSummary] = useState<DeviceMonitorSummary | null>(null);
  const [monitorSummaryByDeviceId, setMonitorSummaryByDeviceId] = useState<Map<number, DeviceMonitorSummary>>(new Map());
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(() => {
    const saved = window.localStorage.getItem(INVENTORY_PAGE_SIZE_KEY);
    const migratedDefault = window.localStorage.getItem(INVENTORY_PAGE_SIZE_MIGRATION_KEY);
    if (saved === "10" && migratedDefault !== "true") {
      window.localStorage.setItem(INVENTORY_PAGE_SIZE_MIGRATION_KEY, "true");
      return 25;
    }
    return saved ? Math.max(1, Number(saved)) : 25;
  });

  const { widths: colWidths, headerRef, startResize: startColResize, reset: resetColWidths } = useInventoryTableColumns({ count: INV_COL_COUNT, storageKey: INV_COL_WIDTHS_KEY, leadingColumns: 1, initialWidths: loadInvColWidths, minWidth: INV_MIN_COL_WIDTH });
  const selectedDevice = graph.devices.find((device) => device.id === selectedDeviceId) ?? null;

  useEffect(() => {
    let cancelled = false;
    setSelectedMonitorSummary(null);
    if (selectedDeviceId === null) return () => { cancelled = true; };
    void api.getMonitoringDevice(accessToken, selectedDeviceId)
      .then((summary) => { if (!cancelled) setSelectedMonitorSummary(summary); })
      .catch(() => { if (!cancelled) setSelectedMonitorSummary(null); });
    return () => { cancelled = true; };
  }, [accessToken, selectedDeviceId]);

  useEffect(() => {
    let cancelled = false;
    async function loadMonitorSummaries() {
      try {
        const rows = await api.listMonitoringDevices(accessToken);
        if (!cancelled) setMonitorSummaryByDeviceId(new Map(rows.map((row) => [row.device_id, row])));
      } catch {
        // Retain the last RTT snapshot if monitoring is temporarily unavailable.
      }
    }
    void loadMonitorSummaries();
    const intervalId = window.setInterval(() => void loadMonitorSummaries(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [accessToken]);
  const groupOptions = useMemo(
    () => [...new Set(graph.devices.map((device) => device.topology_group))].filter(Boolean).sort(compareGroupLabels),
    [graph.devices],
  );
  useEffect(() => {
    if (!filtersOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!filtersRef.current?.contains(event.target as Node)) setFiltersOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || filtersRef.current?.querySelector(".nm-swatch-list")) return;
      setFiltersOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [filtersOpen]);

  // Filter dropdowns carry the same swatch colours as the table chips.
  const groupFilterOptions = useMemo<SwatchOption[]>(
    () => [
      { value: "all", label: "All groups" },
      ...groupOptions.map((name) => {
        const group = groups.find((g) => g.name === name || g.display_name === name);
        return { value: name, label: name, color: resolveEntityColor(group?.color, group?.name ?? name) };
      }),
    ],
    [groupOptions, groups],
  );
  const siteFilterOptions = useMemo<SwatchOption[]>(
    () => [
      { value: "all", label: "All sites" },
      { value: "unassigned", label: "Unassigned" },
      ...sites.map((site) => ({
        value: String(site.id),
        label: site.display_name ?? site.name,
        color: resolveEntityColor(site.color, site.name),
      })),
    ],
    [sites],
  );
  // Bulk-edit menu: same marks as the table so a value is recognisable at a
  // glance. "No change"/"Clear …" stay neutral — they are not entities.
  const bulkGroupOptions = useMemo<SwatchOption[]>(
    () => [
      { value: "", label: "No change" },
      { value: "0", label: "Clear group" },
      ...groups.map((group) => ({
        value: String(group.id),
        label: group.display_name || group.name,
        color: resolveEntityColor(group.color, group.name),
      })),
    ],
    [groups],
  );
  const bulkSiteOptions = useMemo<SwatchOption[]>(
    () => [
      { value: "", label: "No change" },
      { value: "unassign", label: "Clear location" },
      ...sites.map((site) => ({
        value: String(site.id),
        label: site.display_name ?? site.name,
        color: resolveEntityColor(site.color, site.name),
      })),
    ],
    [sites],
  );
  const bulkDeviceTypeOptions = useMemo<SwatchOption[]>(
    () => [
      { value: "", label: "No change" },
      ...deviceTypeOptions.map((type) => ({
        value: type.value,
        label: type.label || formatDeviceTypeLabel(type.value),
        color: resolveEntityColor(type.color, type.value),
        icon: <DeviceTypeIcon type={type.value} size={13} />,
      })),
    ],
    [deviceTypeOptions],
  );
  // Only types actually in use — a filter offering all 17 built-ins when the
  // fleet has three of them is mostly dead options.
  const typeFilterOptions = useMemo<SwatchOption[]>(() => {
    const inUse = new Set(graph.devices.map((device) => device.device_type).filter(Boolean) as string[]);
    const hasUntyped = graph.devices.some((device) => !device.device_type);
    return [
      { value: "all", label: "All types" },
      ...(hasUntyped ? [{ value: "none", label: "No type" }] : []),
      ...deviceTypeOptions
        .filter((type) => inUse.has(type.value))
        .map((type) => ({
          value: type.value,
          label: type.label || formatDeviceTypeLabel(type.value),
          color: resolveEntityColor(type.color, type.value),
          icon: <DeviceTypeIcon type={type.value} size={13} />,
        })),
    ];
  }, [graph.devices, deviceTypeOptions]);
  // Retyping or deleting the last device of a type removes its option; without
  // this the filter would stay set and silently hide every row.
  useEffect(() => {
    if (selectedTypeFilter === "all") return;
    if (!typeFilterOptions.some((option) => option.value === selectedTypeFilter)) {
      setSelectedTypeFilter("all");
    }
  }, [typeFilterOptions, selectedTypeFilter]);

  const liveStatusByDeviceId = useMemo<Map<number, DeviceLiveStatus>>(() => new Map(graph.devices.map((device) => {
    const status = device.status === "disabled"
      ? "disabled"
      : isDeviceMonitoringPaused(device)
      ? "paused"
      : (device.monitor_status ?? device.status);
    return [device.id, {
      device_id: device.id,
      status: status === "paused" ? "unknown" : status,
      latency_ms: null,
      last_checked_at: device.last_monitored_at ?? device.updated_at,
      error: null,
    } satisfies DeviceLiveStatus];
  })), [graph.devices]);

  /**
   * Inventory's row state, filter, and stat cards all read from here so they
   * cannot drift from each other or from Overview/Monitoring. With live ping off
   * they all show the last known state.
   */
  const healthFor = useCallback((device: Device): DeviceHealth => deviceHealth(device, {
    observed: liveStatusByDeviceId.get(device.id)?.status ?? device.monitor_status ?? device.status,
  }), [liveStatusByDeviceId]);

  const scopedDevices = useMemo(() => {
    let devs = selectedGroupFilter === 'all' ? graph.devices : graph.devices.filter((d) => d.topology_group === selectedGroupFilter);
    if (selectedSiteFilter === 'unassigned') {
      devs = devs.filter((d) => d.site_id === null);
    } else if (selectedSiteFilter !== 'all') {
      const siteId = Number(selectedSiteFilter);
      devs = devs.filter((d) => d.site_id === siteId);
    }
    if (selectedTypeFilter === 'none') {
      devs = devs.filter((d) => !d.device_type);
    } else if (selectedTypeFilter !== 'all') {
      devs = devs.filter((d) => d.device_type === selectedTypeFilter);
    }
    if (inventorySearch.trim()) {
      const q = inventorySearch.trim().toLowerCase();
      devs = devs.filter((d) =>
        d.display_name?.toLowerCase().includes(q) ||
        d.hostname?.toLowerCase().includes(q) ||
        d.ip_address?.toLowerCase().includes(q) ||
        d.topology_group?.toLowerCase().includes(q) ||
        d.device_type?.toLowerCase().includes(q) ||
        d.os?.toLowerCase().includes(q)
      );
    }
    return devs;
  }, [graph.devices, selectedGroupFilter, selectedSiteFilter, selectedTypeFilter, inventorySearch]);
  const filteredDevices = useMemo(() => scopedDevices.filter((d) =>
    (statusFilter === "all" || healthFor(d) === statusFilter) && (!favouriteFilter || favouriteIds.has(d.id)),
  ), [scopedDevices, statusFilter, favouriteFilter, favouriteIds, healthFor]);

  const sortedDevices = useMemo(() => {
    return filteredDevices.slice().sort((a, b) => {
      const dir = inventorySortDir === "asc" ? 1 : -1;
      let cmp = 0;
      switch (inventorySortKey) {
        case "device": cmp = deviceLabel(a).toLowerCase().localeCompare(deviceLabel(b).toLowerCase()); break;
        case "ip":     cmp = ipSortKey(a.ip_address).localeCompare(ipSortKey(b.ip_address)); break;
        case "type":   cmp = (a.device_type ?? "").toLowerCase().localeCompare((b.device_type ?? "").toLowerCase()); break;
        // Devices with no OS recorded sort last in both directions rather than
        // forming a large empty block at the top.
        case "os": {
          const oa = a.os?.trim().toLowerCase() ?? "";
          const ob = b.os?.trim().toLowerCase() ?? "";
          if (!oa && !ob) { cmp = 0; break; }
          if (!oa) return 1;
          if (!ob) return -1;
          cmp = oa.localeCompare(ob);
          break;
        }
        case "status": cmp = healthFor(a).localeCompare(healthFor(b)); break;
        case "latency": {
          const la = monitorSummaryByDeviceId.get(a.id)?.avg_rtt_24h ?? Infinity;
          const lb = monitorSummaryByDeviceId.get(b.id)?.avg_rtt_24h ?? Infinity;
          cmp = la - lb;
          break;
        }
        case "group":    cmp = (a.topology_group ?? "").toLowerCase().localeCompare((b.topology_group ?? "").toLowerCase()); break;
        case "location": {
          const sl = (id: number | null) => { const s = sites.find((x) => x.id === id); return (s?.display_name ?? s?.name ?? "").toLowerCase(); };
          cmp = sl(a.site_id).localeCompare(sl(b.site_id));
          break;
        }
        default: cmp = compareDevices(a, b);
      }
      return cmp * dir;
    });
  }, [filteredDevices, inventorySortKey, inventorySortDir, healthFor, monitorSummaryByDeviceId, sites]);

  const paginatedDevices = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return sortedDevices.slice(start, start + pageSize);
  }, [sortedDevices, currentPage, pageSize]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filteredDevices, pageSize]);

  useEffect(() => {
    window.localStorage.setItem(INVENTORY_PAGE_SIZE_KEY, String(pageSize));
  }, [pageSize]);

  useEffect(() => {
    window.localStorage.setItem(INVENTORY_SORT_KEY, JSON.stringify({ key: inventorySortKey, dir: inventorySortDir }));
  }, [inventorySortKey, inventorySortDir]);

  useEffect(() => {
    let cancelled = false;
    async function loadGroups() {
      try {
        const rows = await api.topologyGroups(accessToken);
        if (!cancelled) setGroups(rows);
      } catch {
        // inventory remains functional without group metadata
      }
    }
    async function loadSites() {
      try {
        const rows = await api.sites(accessToken);
        if (!cancelled) setSites(rows);
      } catch {
        // inventory remains functional without site metadata
      }
    }
    async function loadSnmpProfiles() {
      try {
        const rows = await api.listSnmpProfiles(accessToken);
        if (!cancelled) setSnmpProfiles(rows);
      } catch {
        // SNMP controls remain optional
      }
    }
    void loadGroups();
    void loadSites();
    void loadSnmpProfiles();
    return () => {
      cancelled = true;
    };
  }, [accessToken, graph.devices]);

  useEffect(() => {
    if (selectedDeviceId && !graph.devices.some((device) => device.id === selectedDeviceId)) {
      setSelectedDeviceId(null);
    }
  }, [graph.devices, selectedDeviceId]);

  useEffect(() => {
    setSelectedDeviceIds((current) => new Set([...current].filter((id) => graph.devices.some((device) => device.id === id))));
  }, [graph.devices]);

  useEffect(() => {
    if (!canViewSecurity || !accessToken || !selectedDevice) {
      setDeviceSecuritySummary(null);
      setDeviceSecurityLoading(false);
      return;
    }
    const deviceId = selectedDevice.id;
    let cancelled = false;
    async function loadDeviceSummary() {
      setDeviceSecurityLoading(true);
      try {
        const summary = await api.deviceSecurityEvents(accessToken, deviceId, {
          window_hours: 24,
          limit: 8,
        });
        if (!cancelled) {
          setDeviceSecuritySummary(summary);
        }
      } catch (err) {
        if (!cancelled) {
          setDeviceSecuritySummary(null);
          setInventoryError(err instanceof Error ? err.message : "Unable to load device security activity");
        }
      } finally {
        if (!cancelled) {
          setDeviceSecurityLoading(false);
        }
      }
    }
    void loadDeviceSummary();
    return () => {
      cancelled = true;
    };
  }, [accessToken, canViewSecurity, selectedDevice]);

  async function applyBulkActions() {
    if (!canWrite || selectedDeviceIds.size === 0) return;
    const patch: Parameters<typeof api.updateDevice>[2] = {};
    if (bulkGroupId === '0') patch.topology_group_id = null;
    else if (bulkGroupId) patch.topology_group_id = Number(bulkGroupId);
    if (bulkDeviceType) {
      patch.device_type = bulkDeviceType;
      patch.icon = (deviceTypeIconMap[bulkDeviceType] || deviceTypeOptions.find((option) => option.value === bulkDeviceType)?.icon || "device") as DeviceIcon;
    }
    if (bulkSiteId === 'unassign') patch.site_id = null;
    else if (bulkSiteId) patch.site_id = Number(bulkSiteId);
    if (Object.keys(patch).length === 0) return;
    setBusy(true);
    setInventoryError(null);
    try {
      const updatedDevices = await Promise.all([...selectedDeviceIds].map((id) => api.updateDevice(accessToken, id, patch)));
      updatedDevices.forEach(onDeviceChange);
      setSelectedDeviceIds(new Set());
      setBulkGroupId('');
      setBulkDeviceType('');
      setBulkSiteId('');
    } catch (err) {
      setInventoryError(err instanceof Error ? err.message : 'Unable to apply bulk actions');
    } finally {
      setBusy(false);
    }
  }

  function selectAllFiltered() {
    setSelectedDeviceIds(new Set(filteredDevices.map((device) => device.id)));
  }

  function togglePageSelection() {
    const select = pageSelectedCount < paginatedDevices.length;
    setSelectedDeviceIds((current) => {
      const next = new Set(current);
      paginatedDevices.forEach((device) => { if (select) next.add(device.id); else next.delete(device.id); });
      return next;
    });
  }

  function clearSelection() {
    setSelectedDeviceIds(new Set());
  }

  function toggleSort(key: string) {
    if (inventorySortKey === key) {
      setInventorySortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setInventorySortKey(key);
      setInventorySortDir("asc");
    }
  }

  async function deleteSelected(ids = selectedDeviceIds): Promise<boolean> {
    if (!canWrite || ids.size === 0) {
      return false;
    }
    const count = ids.size;
    const confirmed = await confirmAction({
      title: `Delete ${count} device${count === 1 ? "" : "s"}`,
      message: `This permanently deletes ${count} selected device${count === 1 ? "" : "s"} and their relationships.`,
      detail: "Monitoring history and topology links for these devices are removed.",
      confirmLabel: count === 1 ? "Delete device" : `Delete ${count} devices`,
      typeToConfirm: count >= 5 ? "delete" : undefined,
    });
    if (!confirmed) {
      return false;
    }
    setBusy(true);
    setInventoryError(null);
    try {
      const deletedIds = [...ids];
      await Promise.all(deletedIds.map((deviceId) => api.deleteDevice(accessToken, deviceId)));
      onDevicesRemove(deletedIds);
      setSelectedDeviceIds(new Set());
      return true;
    } catch (err) {
      setInventoryError(err instanceof Error ? err.message : 'Unable to delete selected devices');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function updateSelectedStatus(status: DeviceStatus) {
    if (!canWrite || selectedDeviceIds.size === 0) {
      return;
    }
    setBusy(true);
    setInventoryError(null);
    try {
      const updatedDevices = await Promise.all([...selectedDeviceIds].map((deviceId) => api.updateDevice(accessToken, deviceId, { status })));
      updatedDevices.forEach(onDeviceChange);
    } catch (err) {
      setInventoryError(err instanceof Error ? err.message : 'Unable to update selected devices');
    } finally {
      setBusy(false);
    }
  }

  async function submitDeviceUpdate(deviceId: number, payload: DevicePayload) {
    setBusy(true);
    setInventoryError(null);
    try {
      const updated = await api.updateDevice(accessToken, deviceId, payload);
      onDeviceChange(updated);
      toast.success("Device saved", { detail: deviceLabel(updated) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to save device';
      setInventoryError(message);
      return message;
    } finally {
      setBusy(false);
    }
  }

  function toggleFav(deviceId: number) {
    onToggleFavourite(deviceId);
  }

  async function submitNewDevice(payload: DevicePayload) {
    setBusy(true);
    setInventoryError(null);
    try {
      const created = await createDeviceWithReservationConfirmation(accessToken, payload, confirmAction);
      if (!created) return;
      onDeviceChange(created);
      setShowDeviceForm(false);
      toast.success("Device added", { detail: deviceLabel(created) });
    } catch (err) {
      setInventoryError(err instanceof Error ? err.message : 'Unable to create device');
    } finally {
      setBusy(false);
    }
  }

  const groupCount = new Set(graph.devices.map((d) => d.topology_group).filter(Boolean)).size;
  const typeSlices = (() => {
    const counts = new Map<string, number>();
    for (const device of filteredDevices) counts.set(device.device_type ?? "", (counts.get(device.device_type ?? "") ?? 0) + 1);
    return [...counts].map(([value, count]) => {
      const type = deviceTypeOptions.find((option) => option.value === value);
      return value
        ? { label: type?.label || formatDeviceTypeLabel(value), value: count, color: resolveEntityColor(type?.color, value) }
        : { label: "No type", value: count, color: "--dash-muted" };
    }).sort((a, b) => b.value - a.value);
  })();
  // Counted against expected state, so an intentionally-offline device is
  // not an outage — and these totals match the status filter.
  const invOnlineCount = graph.devices.filter((d) => healthFor(d) === "online").length;
  const invOfflineCount = graph.devices.filter((d) => healthFor(d) === "offline").length;

  const latencyFor = useCallback((id: number) => monitorSummaryByDeviceId.get(id)?.avg_rtt_24h ?? null, [monitorSummaryByDeviceId]);
  const selectedDeviceLive = selectedDevice && livePingEnabled ? (liveStatusByDeviceId.get(selectedDevice.id) ?? null) : null;
  const setTopbarNote = useContext(TopbarNoteCtx);

  useEffect(() => {
    if (phoneDevices && phoneDeviceId !== null) {
      setTopbarNote(canWrite && selectedDeviceId === phoneDeviceId ? (
        <button type="button" className="nm-btn nm-btn--icon" aria-label="Edit device" onClick={() => setEditingDevice(true)}><Pencil size={18} aria-hidden="true" /></button>
      ) : "");
      return;
    }
    if (phoneDevices) {
      setTopbarNote((canWrite || canManageDiscovery) ? (
        <ToolbarPopover menu align="end" className="phone-topbar-action" buttonClassName="nm-btn nm-btn--icon" panelClassName="nm-menu-panel" ariaLabel="Add devices" label={<Plus size={20} aria-hidden="true" />}>
          {canWrite && <ToolbarMenuItem icon={<Plus size={16} aria-hidden="true" />} onClick={() => setShowDeviceForm(true)}>Add a device</ToolbarMenuItem>}
          {canManageDiscovery && <ToolbarMenuItem icon={<Radar size={16} aria-hidden="true" />} onClick={() => setShowScanModal(true)}>Scan the network</ToolbarMenuItem>}
          {canWrite && <ToolbarMenuItem icon={<Upload size={16} aria-hidden="true" />} onClick={() => setShowImportModal(true)}>Import from a file</ToolbarMenuItem>}
        </ToolbarPopover>
      ) : "");
      return;
    }
    setTopbarNote(
      <span className={`app-topbar-status${livePingEnabled ? "" : " app-topbar-status--paused"}`}>
        <span aria-hidden="true" />{livePingEnabled ? "Live" : "Paused"}
      </span>,
    );
  }, [livePingEnabled, setTopbarNote, phoneDevices, phoneDeviceId, selectedDeviceId, canWrite, canManageDiscovery]);

  useEffect(() => () => setTopbarNote(""), [setTopbarNote]);

  useEffect(() => {
    const sync = () => { setInventoryView(readInventoryViewFromLocation()); setPhoneDeviceId(readPhoneDevice()); setEditingDevice(false); };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    window.addEventListener(INVENTORY_VIEW_CHANGE_EVENT, sync);
    sync();
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
      window.removeEventListener(INVENTORY_VIEW_CHANGE_EVENT, sync);
    };
  }, []);

  // A selection belongs to the subview where it was made, including history navigation.
  useEffect(() => {
    const returning = inventoryView === "cloud-assets" ? readCloudAssetReturn() : null;
    setSelectedDeviceId(pendingDeviceRef.current ?? returning?.cloudAssetDevice ?? null);
    pendingDeviceRef.current = null;
    if (returning?.cloudAsset) clearCloudAssetReturn();
    setSelectedDeviceIds(new Set());
  }, [inventoryView]);

  const pageSelectedCount = paginatedDevices.filter((device) => selectedDeviceIds.has(device.id)).length;

  const favouriteButton = (
    <button
      type="button"
      className={`nm-btn nm-btn--icon inv-fav-filter${favouriteFilter ? " inv-fav-filter--on" : ""}`}
      aria-label="Favourites only"
      aria-pressed={favouriteFilter}
      onClick={() => setFavouriteFilter((current) => !current)}
      title={favouriteFilter ? "Show all devices" : "Show favourites only"}
    >
      <Star size={14} fill={favouriteFilter ? "currentColor" : "none"} />
    </button>
  );

  const bulkFields = (
    <>
      <div className="inv-bulk-menu-field">
        <span>VLAN / Group</span>
        <SwatchSelect ariaLabel="Bulk set VLAN / group" value={bulkGroupId} options={bulkGroupOptions} onChange={setBulkGroupId} />
      </div>
      <div className="inv-bulk-menu-field">
        <span>Device type</span>
        <SwatchSelect ariaLabel="Bulk set device type" value={bulkDeviceType} options={bulkDeviceTypeOptions} onChange={setBulkDeviceType} />
      </div>
      <div className="inv-bulk-menu-field">
        <span>Location</span>
        <SwatchSelect ariaLabel="Bulk set location" value={bulkSiteId} options={bulkSiteOptions} onChange={setBulkSiteId} />
      </div>
    </>
  );

  const deviceDetails = selectedDevice && (
        <DeviceDetails
          canViewSecurity={canViewSecurity}
          canWrite={canWrite}
          accessToken={accessToken}
          device={selectedDevice}
          deviceTypes={deviceTypeOptions}
          disabled={busy}
          groups={groups}
          snmpProfiles={snmpProfiles}
          sites={sites}
          onGraphChange={onGraphChange}
          liveStatus={selectedDeviceLive}
          monitorSummary={selectedMonitorSummary}
          onSubmit={async (payload) => { await submitDeviceUpdate(selectedDevice.id, payload); }}
          securityLoading={deviceSecurityLoading}
          securitySummary={deviceSecuritySummary}
        />
  );
  useEffect(() => {
    if (inventoryView !== "devices" || phoneDevices || selectedDeviceId === null || !window.matchMedia("(max-width: 980px)").matches) return;
    deviceWorkspaceRef.current?.querySelector<HTMLElement>(".inventory-device-sidebar")?.scrollIntoView({ block: "start" });
  }, [inventoryView, phoneDevices, selectedDeviceId]);

  const deviceOverview = selectedDevice && <InventoryDetailsPanel title="Device Overview" icon={<IconServer size={17} />} onClose={() => setSelectedDeviceId(null)}>{deviceDetails}</InventoryDetailsPanel>;

  if (inventoryView === "cloud-assets") return <CloudAssetsPanel accessToken={accessToken} devices={graph.devices} onNavigate={onNavigate}
    favouriteIds={favouriteIds} onToggleFavourite={onToggleFavourite} onOpenDevice={setSelectedDeviceId}
    selectedDeviceId={selectedDeviceId} deviceDetails={deviceDetails} canWriteIpam={canWriteIpam} healthFor={healthFor}
    canCreateDevice={canWrite} deviceFormOptions={{ deviceTypes: deviceTypeOptions, groups, snmpProfiles, sites }} onDeviceCreated={onDeviceChange}
    latencyFor={latencyFor} onShowInDevices={id => { pendingDeviceRef.current = id; navigateToInventoryView("devices"); }}
    mutationError={inventoryError} />;

  const observationsAlert = (
      <ObservationsAlert
        accessToken={accessToken}
        openObservationCount={openObservationCount}
        onObservationActioned={onObservationActioned}
        onNavigate={onNavigate}
      />
  );
  const dialogs = (
    <>
      {showDeviceForm && (
        <DeviceForm accessToken={accessToken} busy={busy} device={null} cloneSource={null} deviceTypes={deviceTypeOptions} groups={groups} snmpProfiles={snmpProfiles} sites={sites}
          onCancel={() => setShowDeviceForm(false)} onSubmit={submitNewDevice} />
      )}
      {phoneDevices && editingDevice && selectedDevice && (
        <DeviceForm accessToken={accessToken} busy={busy} device={selectedDevice} cloneSource={null} deviceTypes={deviceTypeOptions} groups={groups} snmpProfiles={snmpProfiles} sites={sites}
          onCancel={() => setEditingDevice(false)}
          onSubmit={async (payload) => {
            const problem = await submitDeviceUpdate(selectedDevice.id, payload);
            if (problem) toast.error(problem);
            else setEditingDevice(false);
          }} />
      )}
      {showScanModal && (
        <DiscoveryModal accessToken={accessToken} onCancel={() => setShowScanModal(false)}
          canImport={canWrite}
          onImported={async () => { setShowScanModal(false); await onGraphChange(); }} />
      )}
      {showImportModal && (
        <DeviceImportModal accessToken={accessToken} onClose={() => setShowImportModal(false)}
          onImported={() => { void onGraphChange(); }} />
      )}
    </>
  );

  if (phoneDevices) return (
    <>
      <PhoneDevices
        alert={<>{phoneDeviceId === null && observationsAlert}{inventoryError && <div className="form-error">{inventoryError}</div>}</>}
        chips={[
          { label: "All", count: scopedDevices.length, on: statusFilter === "all" && !favouriteFilter, onPick: () => { setStatusFilter("all"); setFavouriteFilter(false); } },
          { label: "Down", count: scopedDevices.filter((d) => healthFor(d) === "offline").length, on: statusFilter === "offline", onPick: () => { setStatusFilter("offline"); setFavouriteFilter(false); } },
          { label: "Favourites", count: scopedDevices.filter((d) => favouriteIds.has(d.id)).length, on: favouriteFilter, onPick: () => { setStatusFilter("all"); setFavouriteFilter(true); } },
        ]}
        activity={canViewSecurity && readPhonePage().id === "activity"}
        device={selectedDevice && {
          accessToken, busy, canViewSecurity, canWrite, device: selectedDevice, devices: graph.devices, favourite: favouriteIds.has(selectedDevice.id),
          groupLabelFor: (device) => groupChipFor(device, groups)?.label, healthFor, relationships: graph.relationships,
          securityLoading: deviceSecurityLoading, securitySummary: deviceSecuritySummary, sites, snmpProfiles, summaries: monitorSummaryByDeviceId,
          onDelete: () => void deleteSelected(new Set([selectedDevice.id])).then((deleted) => { if (deleted) goPhoneBack("/inventory"); }),
          onSubmit: (payload) => void submitDeviceUpdate(selectedDevice.id, payload),
          onToggleFavourite: toggleFav,
        }}
        deviceId={phoneDeviceId}
        devices={filteredDevices}
        filterCount={[selectedGroupFilter !== "all", selectedSiteFilter !== "all", selectedTypeFilter !== "all", !["all", "offline"].includes(statusFilter)].filter(Boolean).length}
        filters={[
          { label: "VLAN / group", value: selectedGroupFilter, options: groupFilterOptions, onChange: setSelectedGroupFilter },
          { label: "Location", value: selectedSiteFilter, options: siteFilterOptions, onChange: setSelectedSiteFilter },
          { label: "Device type", value: selectedTypeFilter, options: typeFilterOptions, onChange: setSelectedTypeFilter },
          { label: "Status", value: statusFilter, options: INVENTORY_STATUS_FILTER_OPTIONS, onChange: (value) => setStatusFilter(value as InventoryStatusFilter) },
        ]}
        groupLabelFor={(device) => groupChipFor(device, groups)?.label}
        healthFor={healthFor}
        search={inventorySearch}
        summaries={monitorSummaryByDeviceId}
        total={graph.devices.length}
        onClearFilters={clearFilters}
        onSearch={setInventorySearch}
      />
      {dialogs}
    </>
  );

  return (
    <section className="topology-layout inventory-layout inventory-layout--devices" ref={deviceWorkspaceRef}>
      <div className="nm-bento nm-bento--four inventory-bento nm-motion">
      <InsightPanel hero title="Devices by Type" icon={<PieChart size={16} />} className="nm-motion-item" actions={<span className="dash-panel-meta">{typeSlices.length} type{typeSlices.length === 1 ? "" : "s"}</span>}>
        {filteredDevices.length === 0 ? <p className="tool-note nm-chart-empty">{graph.devices.length === 0 ? "No devices yet." : "No devices match the current filters."}</p>
          : <DonutChart viewId="inventory.device-types" label="Devices per device type" items={typeSlices} centre={<CountUp value={filteredDevices.length} />} sub="devices" />}
      </InsightPanel>
      <div className="dash-stats inventory-stats nm-bento-stats nm-summary-band">
        <DashStat className="nm-motion-item"
          label="Devices"
          value={graph.devices.length}
          icon={<IconServer size={20} />}
          accent="teal"
          onClick={() => setStatusFilter("all")}
        />
        <DashStat className="nm-motion-item"
          label="Online"
          value={invOnlineCount}
          sub={livePingEnabled ? undefined : "Last known, live ping off"}
          icon={<IconWifi size={20} />}
          accent="green"
          onClick={() => setStatusFilter((current) => current === "online" ? "all" : "online")}
          active={statusFilter === "online"}
        />
        <DashStat className="nm-motion-item"
          label="Offline"
          value={invOfflineCount}
          icon={<IconWifiOff size={20} />}
          accent={invOfflineCount > 0 ? "red" : "green"}
          onClick={() => setStatusFilter((current) => current === "offline" ? "all" : "offline")}
          active={statusFilter === "offline"}
        />
        <DashStat className="nm-motion-item" label="Groups" value={groupCount} icon={<IconTopologyRing size={20} />} accent="purple" />
      </div>
      </div>

      {observationsAlert}

      {inventoryError && <div className="form-error">{inventoryError}</div>}
      <div className={selectedDevice ? "topology-content details-open" : "topology-content"}>
        <InventoryTableFrame
          toolbar={<>
            <span className="inv-panel-title">
              <span className="inv-panel-title-icon" aria-hidden="true"><IconServer size={17} /></span>
              <span>Devices</span>
              <span className="inv-panel-count">
                {filteredDevices.length !== graph.devices.length
                  ? `${filteredDevices.length} of ${graph.devices.length}`
                  : graph.devices.length}
              </span>
            </span>
            {bulkMode ? (
              <div key="bulk" className="inv-toolbar-controls inv-bulk-bar">
                <strong className="inv-bulk-count">{selectedDeviceIds.size} selected</strong>
                {selectedDeviceIds.size < filteredDevices.length && (
                  <button type="button" className="nm-btn nm-btn--secondary" onClick={selectAllFiltered}>Select all {filteredDevices.length}</button>
                )}
                <ToolbarPopover className="inv-bulk-menu" label={<>Change<ChevronDown size={13} /></>}
                  panelClassName="nm-menu-panel nm-menu-panel--fields">
                  {bulkFields}
                  <button type="button" className="nm-btn nm-btn--primary" disabled={busy} onClick={() => void applyBulkActions()}>Apply changes</button>
                  <div className="inv-bulk-folded">
                    <button type="button" className="nm-btn nm-btn--secondary" disabled={busy} onClick={() => void updateSelectedStatus("online")}>Enable</button>
                    <button type="button" className="nm-btn nm-btn--secondary" disabled={busy} onClick={() => void updateSelectedStatus("disabled")}>Disable</button>
                  </div>
                </ToolbarPopover>
                <button type="button" className="nm-btn nm-btn--secondary inv-bulk-status" disabled={busy} onClick={() => void updateSelectedStatus("online")}>Enable</button>
                <button type="button" className="nm-btn nm-btn--secondary inv-bulk-status" disabled={busy} onClick={() => void updateSelectedStatus("disabled")}>Disable</button>
                <button type="button" className="nm-btn nm-btn--danger" disabled={busy} onClick={() => void deleteSelected()}>Delete</button>
                <button type="button" className="nm-btn nm-btn--icon inv-bulk-clear" aria-label="Clear selection" title="Clear selection" onClick={clearSelection}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ) : (
            <div key="toolbar" className="inv-toolbar-controls">
            <div className="inv-filter-menu" ref={filtersRef}>
            <button
              type="button"
              className={`nm-btn nm-phone-filters-btn${filtersOpen ? " nm-btn--active" : ""}`}
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              Filters
              {menuFilterCount > 0 && <span className="nm-phone-filters-count">{menuFilterCount}</span>}
            </button>
            <div className={`nm-phone-filter-group${filtersOpen ? " is-open" : ""}`}>
            <span className="inv-filter-label" aria-hidden="true">VLAN / group</span>
            <SwatchSelect
              ariaLabel="Filter by VLAN / group"
              value={selectedGroupFilter}
              options={groupFilterOptions}
              onChange={setSelectedGroupFilter}
            />
            <span className="inv-filter-label" aria-hidden="true">Location</span>
            <SwatchSelect
              ariaLabel="Filter by location"
              value={selectedSiteFilter}
              options={siteFilterOptions}
              onChange={setSelectedSiteFilter}
            />
            <span className="inv-filter-label" aria-hidden="true">Device type</span>
            <SwatchSelect
              ariaLabel="Filter by device type"
              value={selectedTypeFilter}
              options={typeFilterOptions}
              onChange={setSelectedTypeFilter}
            />
            <span className="inv-filter-label" aria-hidden="true">Status</span>
            <SwatchSelect
              ariaLabel="Filter by status"
              value={statusFilter}
              options={INVENTORY_STATUS_FILTER_OPTIONS}
              onChange={(value) => setStatusFilter(value as InventoryStatusFilter)}
            />
            </div>
            </div>
            {favouriteButton}
            {activeFilterCount > 0 && (
              <button type="button" className="nm-btn nm-btn--icon" aria-label="Clear filters" title="Clear filters" onClick={clearFilters}>
                <X size={14} aria-hidden="true" />
              </button>
            )}
            <div className="inv-search-box nm-search">
              <Search size={14} className="nm-search-icon" />
              <input
                className="nm-input"
                placeholder="Search devices…"
                value={inventorySearch}
                onChange={(e) => setInventorySearch(e.target.value)}
              />
            </div>
            {canWrite && (
              <div className="nm-split">
                <button type="button" className="nm-btn nm-btn--primary" aria-label="Add device" onClick={() => setShowDeviceForm(true)}>
                  <Plus size={14} aria-hidden="true" />Device
                </button>
                  <ToolbarPopover menu align="end" buttonClassName="nm-btn nm-btn--primary" panelClassName="nm-menu-panel" ariaLabel="More ways to add" label={<ChevronDown size={14} />}>
                    <ToolbarMenuItem icon={<Upload size={14} aria-hidden="true" />} onClick={() => setShowImportModal(true)}>Import from a file</ToolbarMenuItem>
                    {canManageDiscovery && <ToolbarMenuItem icon={<Radar size={14} aria-hidden="true" />} onClick={() => setShowScanModal(true)}>Scan the network</ToolbarMenuItem>}
                  </ToolbarPopover>
              </div>
            )}
            {canManageDiscovery && !canWrite && <button type="button" className="nm-btn" onClick={() => setShowScanModal(true)}>Scan</button>}
            </div>
            )}
          </>}
          header={<>
              {canWrite ? (
                <span className="inventory-row-check">
                  <input type="checkbox" aria-label="Select every device on this page" checked={pageSelectedCount > 0 && pageSelectedCount === paginatedDevices.length}
                    ref={(input) => { if (input) input.indeterminate = pageSelectedCount > 0 && pageSelectedCount < paginatedDevices.length; }}
                    onChange={togglePageSelection} />
                </span>
              ) : <span aria-label="Device selection" />}
              {INVENTORY_SORT_COLUMNS.map((key, i) => {
                const labels = ["Device", "IP", "Device Type", "OS", "Status", "Latency", "VLAN / Group", "Location"];
                const active = inventorySortKey === key;
                return (
                  <InventoryColumnHeading key={key} active={active} ascending={inventorySortDir === "asc"}
                    onSort={() => toggleSort(key)} onResize={i < INV_COL_COUNT - 1 ? (event) => startColResize(i, event) : undefined} onReset={resetColWidths}>
                    {labels[i]}
                  </InventoryColumnHeading>
                );
              })}
          </>}
          headerRef={headerRef}
          fixed={colWidths !== null}
          tableStyle={colWidths ? ({ "--inv-grid-template": invGridTemplate(colWidths) } as CSSProperties) : undefined}
          footer={filteredDevices.length > 0 && <InventoryPagination total={filteredDevices.length} page={currentPage} pageSize={pageSize}
            noun={filteredDevices.length === 1 ? "device" : "devices"} onPageChange={setCurrentPage} onPageSizeChange={setPageSize} />}
        >
            {filteredDevices.length === 0 ? (
              <div className="inventory-empty">No devices match the current filters.</div>
            ) : (
              paginatedDevices.map((device) => {
                const liveStatus = liveStatusByDeviceId.get(device.id) ?? null;
                const monitorSummary = monitorSummaryByDeviceId.get(device.id);
                const status = healthFor(device);
                const statusLabel = deviceHealthLabel(device, {
                  observed: liveStatus?.status ?? device.monitor_status ?? device.status,
                });
                const groupChip = groupChipFor(device, groups);
                const siteChip = siteChipFor(device, sites);
                const typeChip = deviceTypeChipFor(device.device_type, deviceTypeOptions);
                const label = deviceLabel(device);
                return (
                  <div key={device.id} className={device.id === selectedDeviceId ? 'inventory-row active' : 'inventory-row'} onClick={() => setSelectedDeviceId(device.id)}>
                    <span className="inventory-row-check">
                      <input
                        aria-label={`Select ${label}`}
                        checked={selectedDeviceIds.has(device.id)}
                        type="checkbox"
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => {
                          event.stopPropagation();
                          setSelectedDeviceIds((current) => {
                            const next = new Set(current);
                            if (next.has(device.id)) { next.delete(device.id); } else { next.add(device.id); }
                            return next;
                          });
                        }}
                      />
                      <button
                        type="button"
                        className={`fav-btn${favouriteIds.has(device.id) ? " fav-btn--active" : ""}`}
                        title={favouriteIds.has(device.id) ? "Remove from favourites" : "Add to favourites"}
                        onClick={(event) => { event.stopPropagation(); toggleFav(device.id); }}
                      >
                        <Star size={13} fill={favouriteIds.has(device.id) ? "currentColor" : "none"} />
                      </button>
                    </span>
                    <button
                      type="button"
                      className="inventory-row-device"
                      aria-label={`Open ${label} details`}
                      onClick={(event) => { event.stopPropagation(); setSelectedDeviceId(device.id); }}
                    >
                      <span className={`status-dot status-dot--sm ${status}`} />
                      <span>{label}</span>
                    </button>
                    <span className="nm-ip" title={ipTitle(device)}>{device.ip_address || '—'}</span>
                    <span>
                      <EntityChip
                        label={device.device_type ? formatDeviceTypeLabel(device.device_type) : iconLabel(device.icon)}
                        color={typeChip?.color}
                        colorKey={typeChip?.key ?? device.device_type ?? device.icon}
                        icon={<DeviceTypeIcon type={device.device_type} size={13} />}
                      />
                    </span>
                    <span className="inventory-row-os" title={device.os ?? undefined}>
                      {device.os || <span className="dash-dim">—</span>}
                    </span>
                    <span className={`status-pill ${status}`} title={statusLabel}>
                      <span className="status-pill-text">{statusLabel}</span>
                    </span>
                    <span>{monitorSummary?.avg_rtt_24h != null ? `${monitorSummary.avg_rtt_24h.toFixed(1)} ms` : '—'}</span>
                    <span>
                      {groupChip ? (
                        <EntityChip label={groupChip.label} color={groupChip.color} colorKey={groupChip.key} />
                      ) : (
                        <EntityChipEmpty />
                      )}
                    </span>
                    <span>
                      {siteChip ? (
                        <EntityChip label={siteChip.label} color={siteChip.color} colorKey={siteChip.key} />
                      ) : (
                        <EntityChipEmpty />
                      )}
                    </span>
                  </div>
                );
              })
            )}
        </InventoryTableFrame>

        {deviceOverview}
      </div>

      {dialogs}
    </section>
  );
}
