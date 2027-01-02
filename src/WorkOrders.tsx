import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import QRCode from "qrcode";
import { defaultWorkOrderDeadline, localDateInputValue, normalizeWorkOrderDeadline } from "./work-order-deadline";
import { CustomerDocumentInput, CustomerDocumentUpdate, CustomerReference } from "./CustomerDocument";
import { CustomerKind, hasValidCustomerDocument, normalizeTaxId } from "./customer-document";
import { mergeWorkOrderBalances } from "./finance";
import { imeiCheckError, imeiCheckLabels, imeiCheckNotes, imeiForConsulta, ImeiCheckStatus } from "./imei-check";
import { IntakeFace, intakeFaces, IntakePhotos, PatternInput } from "./WorkOrderIntake";
import "./work-orders.css";
import { printReceipt, receiptDate } from "./Receipt";
import { PartSupplierField } from "./Suppliers";
import { PartAction, RequestedPart } from "./PartPurchases";
import { orderIdentity, printThermalLabels } from "./ThermalLabels";
import { ReturnPart } from "./ReturnPart";
import { usePhotoPolicy } from "./WorkOrderSettings";

type CustomerOption = CustomerReference;
type TeamOption = { id: string; full_name: string; role: string };
type ProductOption = { id: string; name: string; sku: string; stock: number; cost_price: number; sale_price: number };
type ServiceOption = { id: string; name: string; price: number };
type CellPhoneBrand = { id: string; name: string };
export type WorkOrderStatus = "pending" | "parts_requested" | "repair_started" | "no_repair" | "completed";
type Priority = "low" | "normal" | "high" | "urgent";
type DeviceUnlockType = "not_provided" | "pattern" | "alphanumeric";
type ICloudStatus = "not_applicable" | "not_checked" | "customer_will_sign_in" | "find_my_enabled" | "find_my_disabled";
type CustomerAuthorizations = {
  diagnosis?: boolean;
  data_access?: boolean;
  authorized_at?: string;
  device_unlock_type?: DeviceUnlockType;
  device_unlock_authorized?: boolean;
  icloud_status?: ICloudStatus;
};
type WorkOrder = {
  os_faturada?: boolean;
  id: string;
  os_number: number;
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  device_type: string;
  brand: string;
  model: string;
  color: string;
  imei: string | null;
  serial_number: string | null;
  reported_issue: string;
  accessories: string[];
  physical_condition: string[];
  internal_notes: string;
  customer_authorizations: CustomerAuthorizations;
  technician_id: string | null;
  priority: Priority;
  status: WorkOrderStatus;
  due_at: string | null;
  diagnosis: string;
  procedures: string;
  repair_started_at: string | null;
  repair_finished_at: string | null;
  no_repair_diagnosis: string;
  no_repair_tests: string;
  no_repair_reason: string;
  no_repair_conclusion: string;
  completion_description: string;
  final_tests: string;
  warranty_months: number | null;
  completed_at: string | null;
  estimate_status: "pending" | "approved" | "rejected";
  estimate_authorized_by: string | null;
  estimate_authorized_at: string | null;
  financial_status: "pending" | "partial" | "paid";
  delivery_status: "in_service" | "pickup_ready" | "delivered";
  delivered_at: string | null;
  delivered_to: string | null;
  delivery_signature: string | null;
  delivery_accessories: string[];
  return_of_order_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};
type WorkOrderItem = {
  id: string;
  work_order_id: string;
  item_type: "service" | "part";
  product_id: string | null;
  service_id: string | null;
  description: string;
  quantity: number;
  unit_cost: number;
  unit_price: number;
  discount_amount: number;
  stock_applied: boolean;
  created_at: string;
};
type WorkOrderPayment = {
  id: string;
  work_order_id: string;
  amount: number;
  method: string;
  installments: number;
  reference: string | null;
  received_at: string;
  installment_number: number;
  payment_status: "pending" | "paid";
  due_at: string | null;
  paid_at: string | null;
  settled_amount: number;
};
type DeviceFace = "front" | "back" | "left" | "right" | "top" | "bottom" | "other";
type WorkOrderAttachment = {
  id: string;
  object_path: string;
  file_name: string;
  content_type: string;
  photo_stage: "entry" | "exit" | "diagnostic" | "other";
  device_face: DeviceFace;
  created_at: string;
  signed_url?: string;
};
type WorkOrderEvent = {
  id: string;
  event_type: string;
  title: string;
  details: Record<string, unknown>;
  created_at: string;
  actor_id: string | null;
};
type Dashboard = {
  status_counts: Record<string, number>;
  overdue: number;
  urgent: number;
  waiting_pickup: number;
  month_revenue: number;
  month_profit: number;
  average_ticket: number;
  order_totals: Record<string, number>;
  technician_completed: Record<string, number>;
};
type CreateDraft = {
  customer_id: string;
  device_type: string;
  brand: string;
  model: string;
  color: string;
  imei: string;
  serial_number: string;
  reported_issue: string;
  priority: Priority;
  due_at: string;
  technician_id: string;
  internal_notes: string;
  accessories: string[];
  physical_condition: string[];
  return_of_order_id: string;
  authorize_diagnosis: boolean;
  authorize_data_access: boolean;
  device_unlock_type: DeviceUnlockType;
  device_unlock_authorized: boolean;
  icloud_status: ICloudStatus;
};

const orderColumns = "id,os_faturada,os_number,customer_id,customer_name,customer_phone,device_type,brand,model,color,imei,serial_number,reported_issue,accessories,physical_condition,internal_notes,customer_authorizations,technician_id,priority,status,due_at,diagnosis,procedures,repair_started_at,repair_finished_at,no_repair_diagnosis,no_repair_tests,no_repair_reason,no_repair_conclusion,completion_description,final_tests,warranty_months,completed_at,estimate_status,estimate_authorized_by,estimate_authorized_at,financial_status,delivery_status,delivered_at,delivered_to,delivery_signature,delivery_accessories,return_of_order_id,created_by,created_at,updated_at";
export const statusNames: Record<WorkOrderStatus, string> = {
  pending: "Pendente",
  parts_requested: "Peças solicitadas",
  repair_started: "Reparo iniciado",
  no_repair: "Sem reparo",
  completed: "Finalizado",
};
function statusTone(order: WorkOrder) {
  return order.status === "completed" && order.os_faturada ? "billed" : order.status;
}

function StatusDot({tone}: {tone: WorkOrderStatus | "billed"}) {
  return <i aria-hidden="true" className={`os-dot ${tone}`} />;
}

function StatusBadge({order}: {order: WorkOrder}) {
  const tone = statusTone(order);
  return <span className={`status-pill ${tone}`}><StatusDot tone={tone} />
    {tone === "billed" ? "Finalizado e faturado" : statusNames[order.status]}
  </span>;
}

const priorityNames: Record<Priority, string> = {
  low: "Baixa",
  normal: "Normal",
  high: "Alta",
  urgent: "Urgente",
};
const priorityOrder: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const statuses: WorkOrderStatus[] = ["pending", "parts_requested", "repair_started", "no_repair", "completed"];
const deviceUnlockOptions: Array<[DeviceUnlockType, string]> = [
  ["not_provided", "Não informado"],
  ["pattern", "Padrão desenhado"],
  ["alphanumeric", "Senha numérica ou alfanumérica"],
];
const iCloudStatusOptions: Array<[ICloudStatus, string]> = [
  ["not_applicable", "Não se aplica"],
  ["not_checked", "Não verificado"],
  ["customer_will_sign_in", "Cliente fará o acesso diretamente no aparelho"],
  ["find_my_enabled", "Buscar iPhone ativado"],
  ["find_my_disabled", "Buscar iPhone desativado"],
];
const accessoriesOptions = ["Carregador", "Cabo USB", "Capa", "Cartão SIM", "Cartão de memória", "Caneta"];
const conditionOptions = ["Tela trincada", "Riscos na carcaça", "Amassado", "Oxidação", "Sem danos aparentes", "Não liga"];
const deviceFaces: Array<[DeviceFace, string]> = [
  ["front", "Frente"],
  ["back", "Traseira"],
  ["left", "Lateral esquerda"],
  ["right", "Lateral direita"],
  ["top", "Parte superior"],
  ["bottom", "Parte inferior"],
  ["other", "Outra"],
];
const photoStageNames: Record<WorkOrderAttachment["photo_stage"], string> = {
  entry: "Entrada",
  exit: "Saída",
  diagnostic: "Diagnóstico",
  other: "Outra",
};
const paymentOptions: Array<[string, string]> = [
  ["cash", "Dinheiro"],
  ["pix", "Pix"],
  ["debit_card", "Cartão de débito"],
  ["credit_card", "Cartão de crédito"],
  ["boleto", "Boleto"],
  ["store_credit", "Fiado"],
];
const detailTabs = [
  ["overview", "Visão geral"],
  ["device", "Cliente e equipamento"],
  ["diagnostic", "Diagnóstico"],
  ["estimate", "Orçamento"],
  ["parts", "Peças e serviços"],
  ["photos", "Fotos e anexos"],
  ["finance", "Financeiro"],
  ["warranty", "Garantia"],
  ["history", "Histórico"],
] as const;
type DetailTab = typeof detailTabs[number][0];

const brl = (value: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
const dateTime = (value: string | null) => value
  ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value))
  : "—";
const durationLabel = (startedAt: string, finishedAt: string | null) => {
  const minutes = Math.max(0, Math.floor(((finishedAt ? new Date(finishedAt) : new Date()).getTime() - new Date(startedAt).getTime()) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainingMinutes = minutes % 60;
  return [days ? `${days}d` : "", hours ? `${hours}h` : "", `${remainingMinutes}min`].filter(Boolean).join(" ");
};

const newDraft = (): CreateDraft => ({
  customer_id: "", device_type: "Celular", brand: "", model: "", color: "", imei: "", serial_number: "",
  reported_issue: "", priority: "normal", due_at: "", technician_id: "", internal_notes: "",
  accessories: [], physical_condition: [], return_of_order_id: "", authorize_diagnosis: false, authorize_data_access: false,
  device_unlock_type: "not_provided", device_unlock_authorized: false, icloud_status: "not_applicable",
});
const amountFor = (items: WorkOrderItem[], field: "unit_price" | "unit_cost") =>
  items.reduce((total, item) => total + Math.max(0, item.quantity * item[field] - (field === "unit_price" ? item.discount_amount : 0)), 0);

function isOrder(value: unknown): value is WorkOrder {
  return typeof value === "object" && value !== null && "id" in value && "os_number" in value;
}

export function WorkOrders({
  registerProduct,
  supabase,
  customers,
  team,
  products,
  services,
  userId,
  role,
  refreshAppData,
}: {
  supabase: SupabaseClient;
  customers: CustomerOption[];
  team: TeamOption[];
  products: ProductOption[];
  services: ServiceOption[];
  userId: string;
  role: string;
  refreshAppData: () => Promise<void>;
  registerProduct: (onCreated: (product: ProductOption) => void) => void;
}) {
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [dashboard, setDashboard] = useState<Dashboard>({
    status_counts: {}, overdue: 0, urgent: 0, waiting_pickup: 0, month_revenue: 0, month_profit: 0,
    average_ticket: 0, order_totals: {}, technician_completed: {},
  });
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<WorkOrderStatus | "all">("all");
  const [priorityFilter, setPriorityFilter] = useState<Priority | "all">("all");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [view, setView] = useState<"table" | "kanban">("table");
  const [showCreate, setShowCreate] = useState(false);
  const photoPolicy = usePhotoPolicy(supabase, showCreate);
  const [draft, setDraft] = useState<CreateDraft>(newDraft());
  const [createStep, setCreateStep] = useState(0);
  const [imeiCheck, setImeiCheck] = useState<ImeiCheckStatus>("");
  const [imeiAcknowledged, setImeiAcknowledged] = useState(false);
  const [brands, setBrands] = useState<CellPhoneBrand[]>([]);
  const [brandsLoading, setBrandsLoading] = useState(false);
  const [brandsError, setBrandsError] = useState("");
  const [showBrandForm, setShowBrandForm] = useState(false);
  const [newBrand, setNewBrand] = useState("");
  const [brandSaving, setBrandSaving] = useState(false);
  const brandsRequest = useRef(0);
  const [intakePhotos, setIntakePhotos] = useState<Partial<Record<IntakeFace, File>>>({});
  const [deviceSecret, setDeviceSecret] = useState("");
  const [revealedAccess, setRevealedAccess] = useState<{ type: "pattern" | "alphanumeric"; secret: string } | null>(null);
  const [customerMode, setCustomerMode] = useState<"existing" | "new">("existing");
  const [newCustomerDraft, setNewCustomerDraft] = useState<{ name: string; phone: string; customer_type: CustomerKind; tax_id: string }>({ name: "", phone: "", customer_type: "individual", tax_id: "" });
  const [customerDocumentKind, setCustomerDocumentKind] = useState<CustomerKind>("individual");
  const [customerDocument, setCustomerDocument] = useState("");
  const [customerToUpdate, setCustomerToUpdate] = useState<CustomerReference | null>(null);
  const [saving, setSaving] = useState(false);
  const [createdLink, setCreatedLink] = useState("");
  const [selectedOrder, setSelectedOrder] = useState<WorkOrder | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>("overview");
  const [items, setItems] = useState<WorkOrderItem[]>([]);
  const [parts, setParts] = useState<RequestedPart[]>([]);
  const [payments, setPayments] = useState<WorkOrderPayment[]>([]);
  const [attachments, setAttachments] = useState<WorkOrderAttachment[]>([]);
  const [events, setEvents] = useState<WorkOrderEvent[]>([]);
  const [itemType, setItemType] = useState<"service" | "part">("service");
  const [itemReference, setItemReference] = useState("");
  const [itemQuantity, setItemQuantity] = useState("1");
  const [itemCost, setItemCost] = useState("0");
  const [itemPrice, setItemPrice] = useState("0");
  const [itemDiscount, setItemDiscount] = useState("0");
  const [partDraft, setPartDraft] = useState({ product_id: "", description: "", supplier: "", quantity: "1", unit_cost: "0", unit_price: "0", expected_at: "" });
  const [newProducts, setNewProducts] = useState<ProductOption[]>([]);
  const [paymentDraft, setPaymentDraft] = useState({ amount: "", method: "pix", installments: "1", first_due_date: "", reference: "" });
  const [advance, setAdvance] = useState(false);
  const [customerApproval, setCustomerApproval] = useState("");
  const [deliveryPerson, setDeliveryPerson] = useState("");
  const [deliveryAccessories, setDeliveryAccessories] = useState<string[]>([]);
  const [signature, setSignature] = useState("");
  const [photoStage, setPhotoStage] = useState<WorkOrderAttachment["photo_stage"]>("entry");
  const [printDocument, setPrintDocument] = useState("");
  const [trackingQr, setTrackingQr] = useState("");
  const [signatureDrawn, setSignatureDrawn] = useState(false);
  const signatureCanvasRef = useRef<HTMLCanvasElement>(null);
  const [pickupOnly, setPickupOnly] = useState(false);
  const [orderQr, setOrderQr] = useState("");
  const [photoFace, setPhotoFace] = useState<DeviceFace>("front");
  const [showServiceForm, setShowServiceForm] = useState(false);
  const [serviceDraft, setServiceDraft] = useState({ name: "", price: "" });
  const [quickCreatedService, setQuickCreatedService] = useState<ServiceOption | null>(null);

  const refresh = useCallback(async () => {
    setOrdersLoading(true);
    setError("");
    const [orderResult, dashboardResult] = await Promise.all([
      supabase.from("work_orders").select(orderColumns).order("created_at", { ascending: false }).limit(300),
      supabase.rpc("work_order_dashboard"),
    ]);
    const issue = orderResult.error ?? dashboardResult.error;
    if (issue) {
      setError(`Não foi possível carregar as ordens de serviço: ${issue.message}`);
    } else {
      setOrders((orderResult.data ?? []) as WorkOrder[]);
      if (dashboardResult.data && typeof dashboardResult.data === "object") {
        setDashboard(dashboardResult.data as Dashboard);
      }
    }
    setOrdersLoading(false);
  }, [supabase]);

  useEffect(() => { void refresh(); }, [refresh]);

  const loadBrands = useCallback(async () => {
    const request = ++brandsRequest.current;
    setBrandsLoading(true);
    setBrandsError("");
    const { data, error: loadError } = await supabase.from("cell_phone_brands").select("id,name").order("name");
    if (request !== brandsRequest.current) return;
    if (loadError) {
      setBrandsError(`Não foi possível carregar as marcas: ${loadError.message}`);
    } else {
      setBrands((data ?? []) as CellPhoneBrand[]);
    }
    setBrandsLoading(false);
  }, [supabase]);

  useEffect(() => {
    if (showCreate && createStep === 1 && draft.device_type === "Celular") void loadBrands();
  }, [showCreate, createStep, draft.device_type, loadBrands]);

  useEffect(() => {
    if (!selectedOrder) {
      setOrderQr("");
      return;
    }
    let active = true;
    setOrderQr("");
    QRCode.toDataURL(orderIdentity(selectedOrder), { width: 180, margin: 1, errorCorrectionLevel: "M" })
      .then((value) => { if (active) setOrderQr(value); })
      .catch((issue: unknown) => {
        if (active) {
          setOrderQr("");
          showError(`Não foi possível gerar o QR Code da OS: ${issue instanceof Error ? issue.message : "falha inesperada"}`);
        }
      });
    return () => { active = false; };
  }, [selectedOrder?.id, selectedOrder?.os_number]);

  const loadOrder = useCallback(async (id: string) => {
    setError("");
    setRevealedAccess(null);
    setCreatedLink("");
    setTrackingQr("");
    const useFinancialBalances = import.meta.env.VITE_FINANCE_DRAFT === "true"
      && ["admin", "manager", "finance", "sales", "staff", "attendant"].includes(role);
    const [orderResult, itemResult, partResult, paymentResult, attachmentResult, eventResult, balanceResult] = await Promise.all([
      supabase.from("work_orders").select(orderColumns).eq("id", id).single(),
      supabase.from("work_order_items").select("id,work_order_id,item_type,product_id,service_id,description,quantity,unit_cost,unit_price,discount_amount,stock_applied,created_at").eq("work_order_id", id).order("created_at"),
      supabase.from("work_order_parts").select("*").eq("work_order_id", id).order("created_at"),
      supabase.from("work_order_payments").select("id,work_order_id,amount,method,installments,installment_number,payment_status,due_at,paid_at,reference,received_at").eq("work_order_id", id).order("due_at", { ascending: true }),
      supabase.from("work_order_attachments").select("id,object_path,file_name,content_type,photo_stage,device_face,created_at").eq("work_order_id", id).order("created_at", { ascending: false }),
      supabase.from("work_order_events").select("id,event_type,title,details,created_at,actor_id").eq("work_order_id", id).order("created_at", { ascending: false }),
      useFinancialBalances ? supabase.rpc("finance_work_order_balances", { p_order_id: id }) : Promise.resolve({ data: null, error: null }),
    ]);
    const issue = orderResult.error ?? itemResult.error ?? partResult.error ?? paymentResult.error ?? attachmentResult.error ?? eventResult.error ?? balanceResult.error;
    if (issue) {
      setError(`Não foi possível abrir a OS: ${issue.message}`);
      return;
    }
    if (!isOrder(orderResult.data)) {
      setError("A ordem de serviço não foi encontrada.");
      return;
    }
    let orderPayments: WorkOrderPayment[];
    try {
      const sourcePayments = (paymentResult.data ?? []) as Omit<WorkOrderPayment, "settled_amount">[];
      orderPayments = useFinancialBalances
        ? mergeWorkOrderBalances(sourcePayments, balanceResult.data)
        : sourcePayments.map((payment) => ({ ...payment, settled_amount: payment.payment_status === "paid" ? Number(payment.amount) : 0 }));
    } catch (issue) {
      setError(`Não foi possível carregar os saldos da OS: ${issue instanceof Error ? issue.message : "erro inesperado"}.`);
      return;
    }
    const withUrls = await Promise.all((attachmentResult.data ?? []).map(async (attachment) => {
      const { data, error: signedUrlError } = await supabase.storage.from("work-order-photos").createSignedUrl(attachment.object_path, 900);
      if (signedUrlError) throw new Error(`Não foi possível gerar acesso privado à foto ${attachment.file_name}: ${signedUrlError.message}`);
      return { ...attachment, signed_url: data.signedUrl } as WorkOrderAttachment;
    })).catch((issue: unknown) => {
      setError(issue instanceof Error ? issue.message : "Não foi possível carregar as fotos privadas da OS.");
      return null;
    });
    if (!withUrls) return;
    setSelectedOrder(orderResult.data);
    setDeliveryPerson(orderResult.data.delivered_to ?? "");
    setDeliveryAccessories(orderResult.data.delivery_accessories ?? []);
    setSignature(orderResult.data.delivery_signature ?? "");
    setSignatureDrawn(Boolean(orderResult.data.delivery_signature));
    setItems((itemResult.data ?? []) as WorkOrderItem[]);
    setParts((partResult.data ?? []).map((part) => ({ received_quantity: 0, received_amount: 0, ...part })) as RequestedPart[]);
    setPayments(orderPayments);
    setAttachments(withUrls);
    setEvents((eventResult.data ?? []) as WorkOrderEvent[]);
    setActiveTab("overview");
    setAdvance(false);
    setPaymentDraft({ amount: "", method: "pix", installments: "1", first_due_date: "", reference: "" });
    setShowCreate(false);
    if (selectedOrder?.id !== id) {
      setPartDraft({ product_id: "", description: "", supplier: "", quantity: "1", unit_cost: "0", unit_price: "0", expected_at: "" });
      setItemReference("");
    }
    return orderResult.data;
  }, [supabase, role, selectedOrder?.id]);

  const sortedOrders = useMemo(() => [...orders].sort((a, b) => {
    const priority = priorityOrder[a.priority] - priorityOrder[b.priority];
    if (priority) return priority;
    if (a.due_at && b.due_at) return a.due_at.localeCompare(b.due_at);
    if (a.due_at) return -1;
    if (b.due_at) return 1;
    return b.created_at.localeCompare(a.created_at);
  }), [orders]);
  const filteredOrders = sortedOrders.filter((order) => {
    const term = query.trim().toLocaleLowerCase("pt-BR");
    const matchesText = !term || [
      String(order.os_number), order.customer_name, order.customer_phone, order.brand, order.model,
      order.reported_issue, order.imei ?? "", order.serial_number ?? "",
    ].some((value) => value.toLocaleLowerCase("pt-BR").includes(term));
    const matchesStatus = statusFilter === "all" || order.status === statusFilter;
    const matchesPriority = priorityFilter === "all" || order.priority === priorityFilter;
    const matchesDue = !overdueOnly || Boolean(order.due_at && new Date(order.due_at) < new Date() && !["completed", "no_repair"].includes(order.status));
    const matchesPickup = !pickupOnly || order.delivery_status === "pickup_ready";
    return matchesText && matchesStatus && matchesPriority && matchesDue && matchesPickup;
  });
  const estimateTotal = amountFor(items, "unit_price");
  const costTotal = amountFor(items, "unit_cost");
  const profit = estimateTotal - costTotal;
  const margin = estimateTotal > 0 ? profit / estimateTotal * 100 : 0;
  const paidTotal = payments.reduce((total, payment) => total + Math.round(payment.settled_amount * 100), 0) / 100;
  const scheduledTotal = payments.reduce((total, payment) => total + Math.round(Number(payment.amount) * 100) - Math.round(payment.settled_amount * 100), 0) / 100;
  const balanceDue = Math.max(0, Math.round(estimateTotal * 100) - Math.round(paidTotal * 100) - Math.round(scheduledTotal * 100)) / 100;
  const outstandingBalance = Math.max(0, Math.round(estimateTotal * 100) - Math.round(paidTotal * 100)) / 100;
  const canEdit = ["admin", "manager", "technician", "sales", "staff", "attendant"].includes(role);
  const canManageTeam = ["admin", "manager"].includes(role);
  const canViewFinance = ["admin", "manager", "finance", "sales", "staff", "attendant"].includes(role);
  const visibleTabs = detailTabs.filter(([key]) => key !== "finance" || canViewFinance);
  const catalog = [...newProducts.filter((p) => !products.some((item) => item.id === p.id)), ...products];
  function selectRequestedProduct(product?: ProductOption) {
    setPartDraft((current) => ({ ...current, product_id: product?.id ?? "", description: product?.name ?? "",
      unit_cost: String(product?.cost_price ?? 0), unit_price: String(product?.sale_price ?? 0) }));
  }
  function createPart(forRequest: boolean) {
    registerProduct((product) => {
      setNewProducts((current) => [...current, product]);
      if (forRequest) selectRequestedProduct(product);
      else {
        setItemType("part");
        setItemReference(product.id);
        setItemCost(String(product.cost_price));
        setItemPrice(String(product.sale_price));
      }
    });
  }
  const selectableServices = quickCreatedService && !services.some(({ id }) => id === quickCreatedService.id)
    ? [...services, quickCreatedService]
    : services;

  function showError(message: string) {
    setError(message);
    setNotice("");
  }

  async function createBrand() {
    const name = newBrand.trim();
    if (!name) {
      showError("Informe o nome da marca.");
      return;
    }
    setBrandSaving(true);
    setError("");
    const { data, error: createError } = await supabase.from("cell_phone_brands")
      .insert({ name }).select("id,name").single();
    setBrandSaving(false);
    if (createError) {
      showError(createError.code === "23505" ? "Esta marca já está cadastrada. Selecione-a na lista." : `Não foi possível cadastrar a marca: ${createError.message}`);
      if (createError.code === "23505") await loadBrands();
      return;
    }
    if (!data) {
      showError("A marca foi enviada, mas não houve confirmação do cadastro. Atualize a lista antes de tentar novamente.");
      await loadBrands();
      return;
    }
    const brand: CellPhoneBrand = { id: data.id, name: data.name };
    setBrands((current) => [...current, brand].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")));
    setDraft((current) => ({ ...current, brand: brand.name }));
    setNewBrand("");
    setShowBrandForm(false);
    setNotice("Marca cadastrada e selecionada.");
  }

  function validateCustomer() {
    if (customerMode === "new" && (!newCustomerDraft.name.trim() || !newCustomerDraft.phone.trim())) {
      showError("Informe o nome e o telefone do novo cliente.");
      return false;
    }
    if (customerMode === "new" && !hasValidCustomerDocument(newCustomerDraft)) {
      showError(`Informe um ${newCustomerDraft.customer_type === "company" ? "CNPJ" : "CPF"} válido para o cliente.`);
      return false;
    }
    const selectedCustomer = customers.find((customer) => customer.id === draft.customer_id);
    if (customerMode === "existing" && selectedCustomer && !selectedCustomer.is_active) {
      showError("Cliente inativo. Reative o cadastro antes de abrir a OS.");
      return false;
    }
    if (customerMode === "existing" && (!selectedCustomer || !hasValidCustomerDocument(selectedCustomer))) {
      showError("Atualize o CPF ou CNPJ do cliente antes de abrir a OS.");
      if (selectedCustomer) setCustomerToUpdate(selectedCustomer);
      return false;
    }
    return true;
  }

  function validateDevice() {
    const missingFields = [!draft.model.trim() && "modelo", !draft.color.trim() && "cor"].filter(Boolean);
    if (missingFields.length) {
      showError(`Preencha ${missingFields.join(" e ")} do equipamento para continuar.`);
      return false;
    }
    const imeiError = imeiCheckError(draft.device_type, draft.imei, imeiCheck, imeiAcknowledged);
    if (imeiError) {
      showError(imeiError);
      return false;
    }
    if (draft.device_unlock_type !== "not_provided" && (!draft.device_unlock_authorized ||
      !deviceSecret || (draft.device_unlock_type === "pattern" && deviceSecret.length < 4))) {
      showError("Informe a senha ou um desenho de pelo menos quatro pontos e confirme a autorização do cliente.");
      return false;
    }
    const missing = intakeFaces.filter(([face]) => !intakePhotos[face]).map(([, label]) => label);
    if (missing.length && !photoPolicy.optional) {
      showError(`Adicione as fotos obrigatórias: ${missing.join(", ")}.`);
      return false;
    }
    return true;
  }

  async function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createStep !== 2) return;
    if (!validateCustomer()) { setCreateStep(0); return; }
    if (!validateDevice()) { setCreateStep(1); return; }
    setSaving(true);
    setError("");
    setNotice("");
    const payload = {
      ...draft,
      model: draft.model.trim(),
      color: draft.color.trim(),
      internal_notes: imeiCheckNotes(draft.device_type, draft.imei, imeiCheck, draft.internal_notes),
      due_at: draft.due_at ? new Date(normalizeWorkOrderDeadline(draft.due_at)).toISOString() : "",
      accessories: draft.accessories,
      physical_condition: draft.physical_condition,
      customer_authorizations: {
        diagnosis: draft.authorize_diagnosis,
        data_access: draft.authorize_data_access,
        device_unlock_type: draft.device_unlock_type,
        device_unlock_authorized: draft.device_unlock_authorized,
        icloud_status: draft.icloud_status,
        authorized_at: new Date().toISOString(),
      },
    };
    const stagedPhotos: Array<{ face: IntakeFace; path: string; file_name: string; content_type: string }> = [];
    const batch = crypto.randomUUID();
    for (const [face, label] of intakeFaces) {
      const file = intakePhotos[face];
      if (!file) continue;
      const path = `${userId}/intake/${batch}/${face}-${crypto.randomUUID()}`;
      const { error: uploadError } = await supabase.storage.from("work-order-photos").upload(path, file, {
        contentType: file.type, upsert: false,
      });
      if (uploadError) {
        const { error: cleanupError } = stagedPhotos.length
          ? await supabase.storage.from("work-order-photos").remove(stagedPhotos.map((photo) => photo.path))
          : { error: null };
        setSaving(false);
        showError(`Não foi possível enviar a foto ${label}: ${uploadError.message}.${cleanupError ? ` Falha ao remover fotos temporárias: ${cleanupError.message}` : ""} A OS não foi criada.`);
        return;
      }
      stagedPhotos.push({ face, path, file_name: file.name, content_type: file.type });
    }
    const { data, error: createError } = await supabase.rpc("create_work_order_intake", {
      p_order: payload,
      p_customer: customerMode === "new" ? { name: newCustomerDraft.name.trim(), phone: newCustomerDraft.phone.trim(), customer_type: newCustomerDraft.customer_type, tax_id: normalizeTaxId(newCustomerDraft.tax_id, newCustomerDraft.customer_type) } : null,
      p_secret: draft.device_unlock_type === "not_provided" ? null : deviceSecret,
      p_photos: stagedPhotos,
    });
    if (createError) {
      const { error: cleanupError } = stagedPhotos.length
        ? await supabase.storage.from("work-order-photos").remove(stagedPhotos.map((photo) => photo.path))
        : { error: null };
      if (createError.message.includes("cada face")) {
        photoPolicy.retry();
        setCreateStep(1);
      }
      setSaving(false);
      showError(`Não foi possível confirmar a abertura da OS: ${createError.message}. Verifique a lista antes de tentar novamente.${cleanupError ? ` Falha ao remover fotos temporárias: ${cleanupError.message}` : ""}`);
      return;
    }
    if (!data || typeof data !== "object" || !("id" in data) || !("tracking_token" in data)) {
      setSaving(false);
      showError("A OS foi processada, mas a resposta do servidor não trouxe o link seguro. Atualize a lista antes de continuar.");
      await refresh();
      return;
    }
    const result = data as { id: string; os_number: number; tracking_token: string };
    if (customerMode === "new") await refreshAppData();
    const link = `${window.location.origin}${window.location.pathname}?os=${encodeURIComponent(result.tracking_token)}`;
    let qrData = "";
    let qrIssue = "";
    try {
      qrData = await QRCode.toDataURL(link, { width: 180, margin: 1, errorCorrectionLevel: "M" });
    } catch (issue) {
      qrIssue = issue instanceof Error ? issue.message : "falha inesperada";
    }
    setDraft(newDraft());
    setImeiCheck("");
    setImeiAcknowledged(false);
    setDeviceSecret("");
    setIntakePhotos({});
    setCreateStep(0);
    setCustomerMode("existing");
    setNewCustomerDraft({ name: "", phone: "", customer_type: "individual", tax_id: "" });
    await refresh();
    const createdOrder = await loadOrder(result.id);
    setCreatedLink(link);
    setTrackingQr(qrData);
    if (qrIssue) showError(`OS #${result.os_number} criada e link disponível, mas não foi possível gerar o QR Code: ${qrIssue}`);
    else setNotice(`OS #${result.os_number} criada. Link seguro de acompanhamento disponível abaixo.`);
    setSaving(false);
    if (createdOrder) printLabels(createdOrder);
  }

  async function revealDeviceAccess() {
    if (!selectedOrder) return;
    const { data, error: accessError } = await supabase.rpc("get_work_order_device_access", { p_order_id: selectedOrder.id });
    if (accessError) { showError(`Não foi possível consultar a senha: ${accessError.message}`); return; }
    if (!data) { showError("Não há senha registrada para esta OS."); return; }
    if ((data.type !== "pattern" && data.type !== "alphanumeric") || typeof data.secret !== "string") {
      showError("O servidor retornou dados de desbloqueio inválidos.");
      return;
    }
    setRevealedAccess({ type: data.type, secret: data.secret });
  }

  async function generateTrackingLink() {
    if (!selectedOrder) return;
    setSaving(true);
    setError("");
    const { data, error: linkError } = await supabase.rpc("create_work_order_tracking_link", { p_order_id: selectedOrder.id });
    setSaving(false);
    if (linkError) {
      showError(`Não foi possível gerar o link seguro: ${linkError.message}`);
      return;
    }
    if (typeof data !== "string" || !/^[0-9a-f]{64}$/.test(data)) {
      showError("O servidor não retornou um token válido para o acompanhamento.");
      return;
    }
    const link = `${window.location.origin}${window.location.pathname}?os=${encodeURIComponent(data)}`;
    setCreatedLink(link);
    try {
      setTrackingQr(await QRCode.toDataURL(link, { width: 180, margin: 1, errorCorrectionLevel: "M" }));
      setNotice("Novo link seguro e QR Code gerados. O link anterior foi invalidado.");
    } catch (issue) {
      setTrackingQr("");
      showError(`Link seguro gerado, mas não foi possível criar o QR Code: ${issue instanceof Error ? issue.message : "falha inesperada"}`);
    }
  }

  async function saveOrder(patch: Partial<WorkOrder>, successMessage: string) {
    if (!selectedOrder) return;
    setError("");
    setNotice("");
    setSaving(true);
    const { error: saveError } = await supabase.from("work_orders").update(patch).eq("id", selectedOrder.id);
    setSaving(false);
    if (saveError) {
      showError(`Não foi possível salvar a OS: ${saveError.message}`);
      return;
    }
    setNotice(successMessage);
    await refresh();
    await loadOrder(selectedOrder.id);
  }

  async function confirmCompletion(order: WorkOrder) {
    setSaving(true);
    try {
      const { data, error: lookupError } = await supabase.rpc("work_order_paid_on", { p_order_id: order.id });
      if (lookupError) {
        showError("Não foi possível conferir a quitação da OS. " + lookupError.message);
        return false;
      }
      if (!data) return true;
      return window.confirm(`OS #${order.os_number} já paga em ${String(data).split("-").reverse().join("/")}.\n\nNão cobre o cliente novamente. A finalização não gera novo lançamento financeiro.\n\nFinalizar a OS?`);
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(status: WorkOrderStatus) {
    if (!selectedOrder) return;
    if (status === "no_repair" && (!selectedOrder.no_repair_diagnosis.trim() || !selectedOrder.no_repair_tests.trim() || !selectedOrder.no_repair_reason.trim() || !selectedOrder.no_repair_conclusion.trim() || !selectedOrder.technician_id)) {
      showError("Preencha diagnóstico, testes, motivo, conclusão e técnico na aba Diagnóstico antes de marcar Sem reparo.");
      setActiveTab("diagnostic");
      return;
    }
    if (status === "completed" && (!selectedOrder.completion_description.trim() || !selectedOrder.final_tests.trim() || selectedOrder.warranty_months === null || !selectedOrder.technician_id)) {
      showError("Preencha serviço realizado, testes finais, garantia e técnico na aba Diagnóstico antes de finalizar.");
      setActiveTab("diagnostic");
      return;
    }
    const patch: Partial<WorkOrder> = { status };
    if (status === "repair_started") patch.repair_started_at = new Date().toISOString();
    if (status === "completed") {
      if (!await confirmCompletion(selectedOrder)) return;
      patch.completed_at = new Date().toISOString();
      patch.delivery_status = "pickup_ready";
    }
    await saveOrder(patch, `Status atualizado para ${statusNames[status]}.`);
  }

  async function addItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedOrder) return;
    const product = itemType === "part" ? catalog.find(({ id }) => id === itemReference) : undefined;
    const service = itemType === "service" ? selectableServices.find(({ id }) => id === itemReference) : undefined;
    const description = product?.name ?? service?.name ?? "";
    if (!description) {
      showError("Selecione uma peça ou serviço para adicionar ao orçamento.");
      return;
    }
    const { error: itemError } = await supabase.from("work_order_items").insert({
      work_order_id: selectedOrder.id,
      item_type: itemType,
      product_id: product?.id ?? null,
      service_id: service?.id ?? null,
      description,
      quantity: Number(itemQuantity),
      unit_cost: Number(itemCost),
      unit_price: Number(itemPrice),
      discount_amount: Number(itemDiscount),
      created_by: userId,
    });
    if (itemError) {
      showError(`Não foi possível adicionar ao orçamento: ${itemError.message}`);
      return;
    }
    setItemReference("");
    setItemQuantity("1");
    setItemCost("0");
    setItemPrice("0");
    setItemDiscount("0");
    setNotice("Item adicionado ao orçamento.");
    await loadOrder(selectedOrder.id);
  }

  async function createService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = serviceDraft.name.trim();
    const price = Number(serviceDraft.price);
    if (!name || !Number.isFinite(price) || price < 0) {
      showError("Informe o nome do serviço e um valor válido.");
      return;
    }
    setSaving(true);
    setError("");
    const { data, error: serviceError } = await supabase
      .from("services")
      .insert({ name, price })
      .select("id,name,price")
      .single();
    setSaving(false);
    if (serviceError) {
      showError(`Não foi possível cadastrar o serviço: ${serviceError.message}`);
      return;
    }
    if (!data) {
      showError("O serviço foi enviado, mas não houve confirmação do cadastro.");
      return;
    }
    const createdService: ServiceOption = { id: data.id, name: data.name, price: Number(data.price) };
    setQuickCreatedService(createdService);
    setItemType("service");
    setItemReference(createdService.id);
    setItemCost("0");
    setItemPrice(String(createdService.price));
    setServiceDraft({ name: "", price: "" });
    setShowServiceForm(false);
    setNotice("Serviço cadastrado e selecionado para esta OS.");
    await refreshAppData();
  }

  async function addRequestedPart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedOrder || saving) return;
    const product = catalog.find((p) => p.id === partDraft.product_id);
    if (!product || !Number.isInteger(Number(partDraft.quantity)) || Number(partDraft.quantity) < 1) {
      showError("Selecione um produto do estoque e informe uma quantidade inteira.");
      return;
    }
    setSaving(true);
    const { error: partError } = await supabase.from("work_order_parts").insert({
      work_order_id: selectedOrder.id,
      product_id: product.id,
      description: product.name,
      supplier_id: partDraft.supplier,
      quantity: Number(partDraft.quantity),
      unit_cost: Number(partDraft.unit_cost),
      unit_price: Number(partDraft.unit_price),
      expected_at: partDraft.expected_at ? new Date(`${partDraft.expected_at}T17:00:00`).toISOString() : null,
      created_by: userId,
    });
    setSaving(false);
    if (partError) {
      showError(`Não foi possível cadastrar a peça solicitada: ${partError.message}`);
      return;
    }
    setPartDraft({ product_id: "", description: "", supplier: "", quantity: "1", unit_cost: "0", unit_price: "0", expected_at: "" });
    setNotice("Solicitação registrada em Visão geral → Peças das ordens de serviço.");
    await loadOrder(selectedOrder.id);
    setActiveTab("parts");
  }

  async function toggleStockApplied(item: WorkOrderItem) {
    const { error: stockError } = await supabase.from("work_order_items").update({ stock_applied: !item.stock_applied }).eq("id", item.id);
    if (stockError) {
      showError(`Não foi possível atualizar a baixa de estoque: ${stockError.message}`);
      return;
    }
    setNotice(item.stock_applied ? "Baixa de estoque desfeita e quantidade devolvida." : "Peça baixada do estoque.");
    await loadOrder(item.work_order_id);
    await refreshAppData();
  }

  async function addPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedOrder) return;
    if (Number(paymentDraft.amount) <= 0 || Number(paymentDraft.amount) > balanceDue + 0.001) {
      showError(`Informe um pagamento maior que zero e até o saldo de ${brl(balanceDue)}.`);
      return;
    }
    if (saving || !canViewFinance) return;
    if (advance && !window.confirm(`Confirma que já recebeu ${brl(Number(paymentDraft.amount))} da OS #${selectedOrder.os_number} por ${paymentOptions.find(([key]) => key === paymentDraft.method)?.[1]}?\nO recebimento será registrado agora no financeiro.`)) return;
    setSaving(true);
    const { error: paymentError } = await supabase.rpc("create_work_order_payment", {
      p_work_order_id: selectedOrder.id,
      p_amount: Number(paymentDraft.amount),
      p_method: paymentDraft.method,
      p_installments: Number(paymentDraft.installments),
      p_first_due_date: paymentDraft.first_due_date || null,
      p_reference: [advance ? "Antecipado" : "", paymentDraft.reference.trim()].filter(Boolean).join(" · ") || null,
    });
    if (paymentError) {
      setSaving(false);
      showError(`Não foi possível registrar o pagamento: ${paymentError.message}`);
      return;
    }
    setPaymentDraft({ amount: "", method: "pix", installments: "1", first_due_date: "", reference: "" });
    setNotice(paymentDraft.method === "boleto" || paymentDraft.method === "store_credit" || paymentDraft.method === "credit_card"
      ? "Parcelas registradas no financeiro da OS."
      : "Pagamento registrado.");
    await loadOrder(selectedOrder.id);
    await refresh();
    setSaving(false);
  }

  async function markPaymentPaid(payment: WorkOrderPayment) {
    const { error: paymentError } = await supabase.rpc("mark_work_order_payment_paid", { p_payment_id: payment.id });
    if (paymentError) {
      showError(`Não foi possível confirmar o recebimento: ${paymentError.message}`);
      return;
    }
    setNotice("Recebimento confirmado.");
    await loadOrder(payment.work_order_id);
    await refresh();
  }

  async function uploadOrderPhoto(orderId: string, file: File, stage: WorkOrderAttachment["photo_stage"], face: DeviceFace): Promise<string | null> {
    if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) return "Imagem inválida ou maior que 10 MB";
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const objectPath = `${orderId}/${crypto.randomUUID()}-${safeName}`;
    const { error: uploadError } = await supabase.storage.from("work-order-photos").upload(objectPath, file, {
      contentType: file.type,
      upsert: false,
    });
    if (uploadError) return uploadError.message;
    const { error: metadataError } = await supabase.from("work_order_attachments").insert({
      work_order_id: orderId, object_path: objectPath, file_name: file.name,
      content_type: file.type, photo_stage: stage, device_face: face, created_by: userId,
    });
    if (metadataError) {
      const { error: cleanupError } = await supabase.storage.from("work-order-photos").remove([objectPath]);
      return `Falha ao registrar a imagem: ${metadataError.message}${cleanupError ? `; falha ao remover arquivo enviado: ${cleanupError.message}` : ""}`;
    }
    return null;
  }

  async function addPhotos(files: FileList | null) {
    if (!selectedOrder || !files?.length) return;
    setSaving(true);
    setError("");
    for (const file of Array.from(files)) {
      const issue = await uploadOrderPhoto(selectedOrder.id, file, photoStage, photoFace);
      if (issue) {
        setSaving(false);
        showError(`Não foi possível anexar ${file.name}: ${issue}`);
        return;
      }
    }
    setSaving(false);
    setNotice("Fotos anexadas em armazenamento privado.");
    await loadOrder(selectedOrder.id);
  }

  async function assignRole(profile: TeamOption, nextRole: string) {
    const { error: roleError } = await supabase.from("profiles").update({ role: nextRole }).eq("id", profile.id).select("id").single();
    if (roleError) {
      showError(`Não foi possível alterar a função de ${profile.full_name}: ${roleError.message}`);
      return;
    }
    setNotice(`Função de ${profile.full_name} atualizada.`);
    window.location.reload();
  }

  function signaturePoint(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = signatureCanvasRef.current;
    if (!canvas) return null;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * canvas.width / bounds.width,
      y: (event.clientY - bounds.top) * canvas.height / bounds.height,
    };
  }

  function startSignature(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = signatureCanvasRef.current;
    const point = signaturePoint(event);
    const context = canvas?.getContext("2d");
    if (!canvas || !context || !point) return;
    canvas.setPointerCapture(event.pointerId);
    context.beginPath();
    context.moveTo(point.x, point.y);
    context.lineWidth = 3;
    context.lineCap = "round";
    context.strokeStyle = "#252a3b";
    setSignatureDrawn(true);
  }

  function drawSignature(event: React.PointerEvent<HTMLCanvasElement>) {
    const context = signatureCanvasRef.current?.getContext("2d");
    const point = signaturePoint(event);
    if (!context || !point || event.buttons === 0) return;
    context.lineTo(point.x, point.y);
    context.stroke();
  }

  function finishSignature() {
    const canvas = signatureCanvasRef.current;
    if (!canvas || !signatureDrawn) return;
    setSignature(canvas.toDataURL("image/png"));
  }

  function clearSignature() {
    const canvas = signatureCanvasRef.current;
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    setSignature("");
    setSignatureDrawn(false);
  }

  function openWhatsApp(message: string) {
    if (!selectedOrder) return;
    const phone = selectedOrder.customer_phone.replace(/\D/g, "");
    if (phone.length < 10) {
      showError("O telefone cadastrado não tem um número válido para abrir o WhatsApp.");
      return;
    }
    window.open(`https://wa.me/${phone.startsWith("55") ? phone : `55${phone}`}?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
  }

  function printLabels(order: WorkOrder) {
    try {
      printThermalLabels(order);
    } catch {
      showError("Não foi possível imprimir as etiquetas. Use Reimprimir etiquetas na OS.");
    }
  }

  async function showPrintDocument(kind: string) {
    if (kind === "label") {
      setPrintDocument(kind);
      window.setTimeout(() => {
        window.print();
        setPrintDocument("");
      }, 100);
      return;
    }
    const order = selectedOrder;
    if (!order) return;
    const number = String(order.os_number).padStart(3, "0");
    const intake = kind === "entry" || kind === "order";
    const titles: Record<string, string> = {
      entry: "Comprovante de entrada", order: "Ordem de serviço", estimate: "Orçamento",
      report: "Laudo técnico", delivery: "Comprovante de entrega", warranty: "Termo de garantia",
    };
    try {
      const qr = await QRCode.toDataURL(orderIdentity(order), { width: 480, margin: 3, errorCorrectionLevel: "M" });
      await printReceipt(supabase, <>
        <section className="center">
          <h1>{kind === "entry" ? "Ordem de serviço" : titles[kind]}</h1>
          <h2>{intake ? "Nº" : "OS nº"} {number}</h2>
          {kind === "entry" && <strong>Comprovante de entrada</strong>}
        </section>
        <section><strong>Entrada {receiptDate(order.created_at)}</strong>
          <p>Prazo previsto {receiptDate(order.due_at)}</p></section>
        <section><h3>Cliente</h3><strong>{order.customer_name}</strong><p>{order.customer_phone}</p></section>
        <section><h3>Equipamento</h3>
          <strong>{[order.device_type, order.brand, order.model].filter(Boolean).join(" ")}</strong>
          {order.color && <p>Cor {order.color}</p>}
          {intake && <><p>Acessórios {order.accessories.join(", ") || "Nenhum"}</p>
            <p>Condição física {order.physical_condition.join(", ") || "Não informada"}</p></>}
          <p className="issue"><strong>Defeito informado</strong></p><p>{order.reported_issue}</p>
        </section>
        {intake && <section><h3>Autorizações</h3>
          <p>Diagnóstico {order.customer_authorizations.diagnosis ? "autorizado" : <strong>NÃO autorizado</strong>}</p>
          <p>Acesso a dados {order.customer_authorizations.data_access ? "autorizado" : <strong>NÃO autorizado</strong>}</p>
        </section>}
        {(kind === "estimate" || kind === "order") && <section><h3>Itens e serviços</h3>
          {items.map((item) => <div className="amount line" key={item.id}><span>{item.quantity} × {item.description}</span>
            <strong>{brl(Math.max(0, item.quantity * item.unit_price - item.discount_amount))}</strong></div>)}
          <strong>Total {brl(estimateTotal)}</strong></section>}
        {kind === "report" && <><section><h3>Diagnóstico</h3><p>{order.no_repair_diagnosis}</p></section>
          <section><h3>Testes realizados</h3><p>{order.no_repair_tests}</p></section>
          <section><h3>Motivo</h3><p>{order.no_repair_reason}</p></section>
          <section><h3>Conclusão</h3><p>{order.no_repair_conclusion}</p></section></>}
        {kind === "warranty" && <section><h3>Serviço realizado</h3><p>{order.completion_description}</p>
          <p>Garantia de {order.warranty_months ?? 0} meses</p></section>}
        {kind === "delivery" && <section><p>Retirado por {order.delivered_to || deliveryPerson}</p>
          {order.delivery_signature?.startsWith("data:image/") && <img className="signed" src={order.delivery_signature} alt="Assinatura digital da retirada" />}
          <p>Acessórios conferidos {order.delivery_accessories.join(", ")}</p></section>}
        <section className="center line"><img className="qr" src={qr} alt="QR de identificação" />
          <strong>Identificação da OS nº {number}</strong></section>
        {trackingQr && <div className="center line"><img className="qr" src={trackingQr} alt="QR de acompanhamento" />Acompanhe sua OS</div>}
        {intake && <div className="line"><div className="signature">Assinatura do cliente</div>
          <div className="signature">Responsável pela entrada</div></div>}
      </>);
    } catch (issue) {
      showError(issue instanceof Error ? issue.message : "Não foi possível imprimir o documento.");
    }
  }

  function displayOrder(order: WorkOrder) {
    const overdue = Boolean(order.due_at && new Date(order.due_at) < new Date() && !["completed", "no_repair"].includes(order.status));
    return (
      <button type="button" className={`work-order-card ${overdue ? "is-overdue" : ""}`} key={order.id} onClick={() => void loadOrder(order.id)}>
        <span className="work-order-card-top"><strong>OS #{order.os_number}</strong><span className={`priority-pill ${order.priority}`}>{priorityNames[order.priority]}</span></span>
        <strong className="work-order-card-customer">{order.customer_name}</strong>
        <span className="work-order-card-device">{[order.device_type, order.brand, order.model].filter(Boolean).join(" · ")}</span>
        <span className="work-order-card-issue">{order.reported_issue}</span>
        <span className="work-order-card-bottom"><StatusBadge order={order} /><span>{order.due_at ? dateTime(order.due_at) : "Sem prazo"}</span></span>
      </button>
    );
  }

  return (
    <div className="work-orders">
      {customerToUpdate && <CustomerDocumentUpdate supabase={supabase} customer={customerToUpdate} onClose={() => setCustomerToUpdate(null)}
        onUpdated={(updated) => { setCustomerToUpdate(null); setDraft((current) => ({ ...current, customer_id: updated.id })); void refreshAppData(); }} />}
      {error && <div className="alert error work-order-alert" role="alert">{error}<button type="button" onClick={() => void refresh()}>Tentar novamente</button></div>}
      {notice && <div className="alert success work-order-alert" role="status">{notice}</div>}
      {createdLink && <div className="work-order-link-box"><strong>Link seguro do cliente</strong>{trackingQr && <img className="work-order-qr" src={trackingQr} alt={`QR Code de acompanhamento da OS ${selectedOrder?.os_number ?? ""}`} />}<input readOnly value={createdLink} aria-label="Link seguro de acompanhamento" /><div className="work-order-link-actions"><button className="button secondary" type="button" onClick={() => void navigator.clipboard.writeText(createdLink).then(() => setNotice("Link copiado."), (issue: unknown) => showError(issue instanceof Error ? issue.message : "Não foi possível copiar o link."))}>Copiar link</button><button className="button secondary" type="button" onClick={() => showPrintDocument("label")}>Imprimir etiqueta QR</button></div></div>}

      {selectedOrder ? (
        <section className="panel work-order-detail">
          <div className="work-order-detail-heading">
            <button type="button" className="button secondary" onClick={() => { setSelectedOrder(null); setCreatedLink(""); setTrackingQr(""); }}>← Voltar às ordens</button>
            <div className="work-order-detail-title"><div><span className="eyebrow">ORDEM DE SERVIÇO</span><h2>OS #{selectedOrder.os_number}</h2></div>{orderQr && <div className="work-order-identification-qr"><img src={orderQr} alt={`QR Code de identificação da OS ${selectedOrder.os_number}`} /><span>Identificação da OS</span></div>}<div className="work-order-toolbar">
              <button type="button" className="button secondary" onClick={() => showPrintDocument("entry")}>Comprovante de entrada</button>
              <button type="button" className="button secondary" onClick={() => showPrintDocument("order")}>Imprimir OS / PDF</button>
              <button type="button" className="button secondary" onClick={() => printLabels(selectedOrder)}>Reimprimir 3 etiquetas QR · 33 × 21 mm</button>
              <button type="button" className="button secondary" disabled={!canEdit || saving} onClick={() => void generateTrackingLink()}>Gerar link seguro</button>
              <select aria-label="Mensagem do WhatsApp" defaultValue="" onChange={(event) => {
                const messages: Record<string, string> = {
                  entry: `Olá, ${selectedOrder.customer_name}. Recebemos seu equipamento ${selectedOrder.device_type} para avaliação na OS #${selectedOrder.os_number}.`,
                  estimate: `Olá, ${selectedOrder.customer_name}. O orçamento da OS #${selectedOrder.os_number} ficou em ${brl(estimateTotal)}. Responda autorizando ou recusando para registrarmos a decisão.`,
                  progress: `Olá, ${selectedOrder.customer_name}. A OS #${selectedOrder.os_number} está em ${statusNames[selectedOrder.status]}.`,
                  completed: `Olá, ${selectedOrder.customer_name}. O serviço da OS #${selectedOrder.os_number} foi finalizado.`,
                  pickup: `Olá, ${selectedOrder.customer_name}. Seu equipamento da OS #${selectedOrder.os_number} está aguardando retirada.`,
                };
                const message = messages[event.target.value];
                if (message) openWhatsApp(message);
                event.currentTarget.value = "";
              }}><option value="" disabled>WhatsApp: enviar mensagem</option><option value="entry">Recebimento</option><option value="estimate">Orçamento</option><option value="progress">Andamento</option><option value="completed">Conclusão</option><option value="pickup">Retirada</option></select>
            </div></div>
            <div className="work-order-tabs" role="tablist">{visibleTabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={activeTab === key} className={activeTab === key ? "active" : ""} onClick={() => setActiveTab(key)}>{label}</button>)}</div>
          </div>
          <div className="work-order-detail-body">
            {activeTab === "overview" && <div className="work-order-overview">
              <div className="work-order-facts">
                <div><small>Status técnico</small><StatusBadge order={selectedOrder} /></div>
                <div><small>Entrega</small><strong>{selectedOrder.delivery_status === "in_service" ? "Em assistência" : selectedOrder.delivery_status === "pickup_ready" ? "Aguardando retirada" : "Entregue"}</strong></div>
                <div><small>Prioridade</small><span className={`priority-pill ${selectedOrder.priority}`}>{priorityNames[selectedOrder.priority]}</span></div>
                <div><small>Prazo</small><strong className={selectedOrder.due_at && new Date(selectedOrder.due_at) < new Date() && !["completed", "no_repair"].includes(selectedOrder.status) ? "work-order-overdue" : ""}>{dateTime(selectedOrder.due_at)}</strong></div>
                <div><small>Orçamento</small><strong>{selectedOrder.estimate_status === "approved" ? "Aprovado" : selectedOrder.estimate_status === "rejected" ? "Reprovado" : "Pendente"}</strong></div>
                <div><small>Financeiro</small><strong>{selectedOrder.financial_status === "paid" ? "Pago" : selectedOrder.financial_status === "partial" ? "Parcial" : "Pendente"}</strong></div>
                <div><small>Saldo</small><strong>{brl(outstandingBalance)}</strong></div>
                <div><small>Tempo de execução</small><strong>{selectedOrder.repair_started_at ? durationLabel(selectedOrder.repair_started_at, selectedOrder.repair_finished_at) : "Não iniciado"}</strong></div>
              </div>
              <div className="work-order-summary-grid">
                <section><h3>Cliente</h3><strong>{selectedOrder.customer_name}</strong><span>{selectedOrder.customer_phone}</span></section>
                <section><h3>Equipamento</h3><strong>{[selectedOrder.device_type, selectedOrder.brand, selectedOrder.model].filter(Boolean).join(" · ")}</strong><span>{selectedOrder.imei ? `IMEI ${selectedOrder.imei}` : selectedOrder.serial_number ? `S/N ${selectedOrder.serial_number}` : "Sem identificador informado"}</span></section>
                <section className="span-all"><h3>Defeito relatado</h3><p>{selectedOrder.reported_issue}</p></section>
              </div>
              <div className="work-order-status-actions">
                <label>Alterar status técnico<select value={selectedOrder.status} disabled={!canEdit || saving} onChange={(event) => void changeStatus(event.target.value as WorkOrderStatus)}>{statuses.map((status) => <option key={status} value={status}>{statusNames[status]}</option>)}</select></label>
                <label>Prioridade<select value={selectedOrder.priority} disabled={!canEdit || saving} onChange={(event) => void saveOrder({ priority: event.target.value as Priority }, "Prioridade atualizada.")}>{Object.entries(priorityNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
                <label>Técnico responsável<select value={selectedOrder.technician_id ?? ""} disabled={!canEdit || saving} onChange={(event) => void saveOrder({ technician_id: event.target.value || null }, "Técnico responsável atualizado.")}><option value="">Não atribuído</option>{team.filter((member) => member.role === "technician" || member.role === "admin" || member.role === "manager").map((member) => <option value={member.id} key={member.id}>{member.full_name || member.role}</option>)}</select></label>
              </div>
            </div>}

            {activeTab === "device" && <div className="work-order-summary-grid">
              <section><h3>Cliente</h3><strong>{selectedOrder.customer_name}</strong><span>{selectedOrder.customer_phone}</span></section>
              <section><h3>Equipamento</h3><strong>{[selectedOrder.device_type, selectedOrder.brand, selectedOrder.model, selectedOrder.color].filter(Boolean).join(" · ")}</strong><span>{selectedOrder.imei ? `IMEI: ${selectedOrder.imei}` : "IMEI não informado"}</span><span>{selectedOrder.serial_number ? `Série: ${selectedOrder.serial_number}` : "Número de série não informado"}</span></section>
              <section><h3>Acessórios recebidos</h3><span>{selectedOrder.accessories.length ? selectedOrder.accessories.join(", ") : "Nenhum acessório marcado"}</span></section>
              <section><h3>Condição física registrada</h3><span>{selectedOrder.physical_condition.length ? selectedOrder.physical_condition.join(", ") : "Sem observações"}</span></section>
              <section className="span-all"><h3>Autorizações do cliente</h3><span>{selectedOrder.customer_authorizations.diagnosis ? "Diagnóstico autorizado" : "Diagnóstico não marcado"} · {selectedOrder.customer_authorizations.data_access ? "Acesso a dados autorizado" : "Acesso a dados não autorizado"}</span></section>
              <section><h3>Desbloqueio do aparelho</h3><span>{deviceUnlockOptions.find(([value]) => value === selectedOrder.customer_authorizations.device_unlock_type)?.[1] ?? "Não informado"}</span><span>{selectedOrder.customer_authorizations.device_unlock_authorized ? "Cliente autorizou o desbloqueio" : "Desbloqueio não autorizado"}</span>
                {selectedOrder.delivery_status !== "delivered" && (["admin", "manager"].includes(role) || (role === "technician" && selectedOrder.technician_id === userId)) && selectedOrder.customer_authorizations.device_unlock_type !== "not_provided" && <button className="button secondary" type="button" onClick={() => revealedAccess ? setRevealedAccess(null) : void revealDeviceAccess()}>{revealedAccess ? "Ocultar senha" : "Consultar senha"}</button>}
                {revealedAccess && (revealedAccess.type === "pattern" ? <PatternInput value={revealedAccess.secret} readOnly /> : <strong>{revealedAccess.secret}</strong>)}
              </section>
              <section><h3>iCloud / Buscar iPhone</h3><span>{iCloudStatusOptions.find(([value]) => value === selectedOrder.customer_authorizations.icloud_status)?.[1] ?? "Não verificado"}</span><span>Senha não registrada; acesso feito pelo cliente no aparelho.</span></section>
              <section className="span-all"><h3>Observações internas</h3><p>{selectedOrder.internal_notes || "Sem observações internas."}</p></section>
            </div>}

            {activeTab === "diagnostic" && <div className="work-order-form-grid">
              <label>Técnico responsável<select value={selectedOrder.technician_id ?? ""} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, technician_id: event.target.value || null })}><option value="">Selecione</option>{team.filter((member) => ["technician", "admin", "manager"].includes(member.role)).map((member) => <option value={member.id} key={member.id}>{member.full_name}</option>)}</select></label>
              <label className="span-all">Diagnóstico técnico<textarea value={selectedOrder.diagnosis} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, diagnosis: event.target.value })} /></label>
              <label className="span-all">Procedimentos realizados<textarea value={selectedOrder.procedures} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, procedures: event.target.value })} /></label>
              <div className="work-order-form-actions"><button type="button" className="button secondary" disabled={!canEdit || saving} onClick={() => void saveOrder({ technician_id: selectedOrder.technician_id, diagnosis: selectedOrder.diagnosis, procedures: selectedOrder.procedures }, "Diagnóstico e procedimentos salvos.")}>Salvar diagnóstico</button></div>
              <div className="work-order-section-divider span-all"><h3>Laudo obrigatório — Sem reparo</h3><p>O banco também impede a mudança de status enquanto houver campos vazios.</p></div>
              <label>Diagnóstico do laudo<textarea value={selectedOrder.no_repair_diagnosis} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, no_repair_diagnosis: event.target.value })} /></label>
              <label>Testes realizados<textarea value={selectedOrder.no_repair_tests} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, no_repair_tests: event.target.value })} /></label>
              <label>Motivo da não realização<textarea value={selectedOrder.no_repair_reason} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, no_repair_reason: event.target.value })} /></label>
              <label>Conclusão técnica<textarea value={selectedOrder.no_repair_conclusion} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, no_repair_conclusion: event.target.value })} /></label>
              <div className="work-order-form-actions span-all"><button type="button" className="button secondary" disabled={!canEdit || saving} onClick={() => void saveOrder({
                technician_id: selectedOrder.technician_id, diagnosis: selectedOrder.diagnosis, procedures: selectedOrder.procedures,
                no_repair_diagnosis: selectedOrder.no_repair_diagnosis, no_repair_tests: selectedOrder.no_repair_tests,
                no_repair_reason: selectedOrder.no_repair_reason, no_repair_conclusion: selectedOrder.no_repair_conclusion,
              }, "Laudo salvo.")}>Salvar laudo</button><button type="button" className="button secondary" onClick={() => showPrintDocument("report")}>Imprimir laudo</button></div>
              <div className="work-order-section-divider span-all"><h3>Conclusão do reparo</h3></div>
              <label>Serviço realizado<textarea value={selectedOrder.completion_description} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, completion_description: event.target.value })} /></label>
              <label>Testes finais<textarea value={selectedOrder.final_tests} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, final_tests: event.target.value })} /></label>
              <label>Garantia (meses)<input type="number" min="0" max="120" value={selectedOrder.warranty_months ?? ""} disabled={!canEdit} onChange={(event) => setSelectedOrder({ ...selectedOrder, warranty_months: event.target.value === "" ? null : Number(event.target.value) })} /></label>
              <div className="work-order-form-actions"><button type="button" className="button secondary" disabled={!canEdit || saving} onClick={() => void saveOrder({
                technician_id: selectedOrder.technician_id, completion_description: selectedOrder.completion_description,
                final_tests: selectedOrder.final_tests, warranty_months: selectedOrder.warranty_months,
              }, "Dados de conclusão salvos.")}>Salvar conclusão</button></div>
            </div>}

            {activeTab === "estimate" && <div className="work-order-estimate">
              <div className="work-order-total-strip"><span>Orçamento <strong>{brl(estimateTotal)}</strong></span><span>Custo <strong>{brl(costTotal)}</strong></span><span>Lucro bruto <strong>{brl(profit)}</strong></span><span>Margem <strong>{margin.toFixed(1)}%</strong></span></div>
              {canViewFinance && balanceDue > 0 && !["completed", "no_repair"].includes(selectedOrder.status) &&
                <button type="button" className="button primary" onClick={() => {
                  setAdvance(true);
                  setPaymentDraft({ amount: balanceDue.toFixed(2), method: "pix", installments: "1", first_due_date: "", reference: "" });
                  setActiveTab("finance");
                }}>Receber antecipado · {brl(balanceDue)}</button>}
              <div className="work-order-approval-row"><strong>Status: {selectedOrder.estimate_status === "approved" ? "Aprovado" : selectedOrder.estimate_status === "rejected" ? "Reprovado" : "Pendente"}</strong><input aria-label="Nome de quem autorizou" placeholder="Quem autorizou (cliente)" value={customerApproval} onChange={(event) => setCustomerApproval(event.target.value)} /><button type="button" className="button secondary" disabled={!canEdit || !customerApproval.trim()} onClick={() => void saveOrder({ estimate_status: "approved", estimate_authorized_by: customerApproval.trim(), estimate_authorized_at: new Date().toISOString() }, "Aprovação do orçamento registrada.")}>Aprovar</button><button type="button" className="button secondary" disabled={!canEdit || !customerApproval.trim()} onClick={() => void saveOrder({ estimate_status: "rejected", estimate_authorized_by: customerApproval.trim(), estimate_authorized_at: new Date().toISOString() }, "Reprovação do orçamento registrada.")}>Reprovar</button><button type="button" className="button secondary" onClick={() => showPrintDocument("estimate")}>Imprimir orçamento</button><button type="button" className="button secondary" onClick={() => openWhatsApp(`Olá, ${selectedOrder.customer_name}. O orçamento da OS #${selectedOrder.os_number} ficou em ${brl(estimateTotal)}. Responda autorizando ou recusando para registrarmos a decisão.`)}>Enviar pelo WhatsApp</button></div>
              <div className="table-wrap"><table><thead><tr><th>ITEM</th><th>TIPO</th><th>QTD.</th><th>CUSTO</th><th>PREÇO</th><th>DESCONTO</th><th>TOTAL</th><th>ESTOQUE</th></tr></thead><tbody>
                {items.map((item) => <tr key={item.id}><td>{item.description}</td><td>{item.item_type === "part" ? "Peça" : "Serviço"}</td><td>{item.quantity}</td><td>{brl(item.unit_cost * item.quantity)}</td><td>{brl(item.unit_price * item.quantity)}</td><td>{brl(item.discount_amount)}</td><td>{brl(Math.max(0, item.quantity * item.unit_price - item.discount_amount))}</td><td>{item.item_type === "part" && item.product_id ? <button className="text-button" type="button" disabled={!canEdit} onClick={() => void toggleStockApplied(item)}>{item.stock_applied ? "Baixada · devolver" : "Dar baixa"}</button> : "—"}</td></tr>)}
                {!items.length && <tr><td colSpan={8}>Adicione serviços ou peças para montar o orçamento.</td></tr>}
              </tbody></table></div>
              <div className="work-order-service-catalog">
                <div><h3>Catálogo de serviços</h3><button type="button" className="button secondary" onClick={() => setShowServiceForm(!showServiceForm)}>{showServiceForm ? "Fechar cadastro" : "+ Cadastrar serviço"}</button></div>
                {showServiceForm && <form className="work-order-service-form" onSubmit={(event) => void createService(event)}>
                  <label>Nome do serviço<input required maxLength={120} value={serviceDraft.name} onChange={(event) => setServiceDraft({ ...serviceDraft, name: event.target.value })} placeholder="Ex.: Formatação" /></label>
                  <label>Valor (R$)<input required type="number" min="0" step="0.01" value={serviceDraft.price} onChange={(event) => setServiceDraft({ ...serviceDraft, price: event.target.value })} placeholder="0,00" /></label>
                  <button className="button primary" type="submit" disabled={!canEdit || saving}>{saving ? "Salvando…" : "Salvar serviço"}</button>
                </form>}
              </div>
              <form className="work-order-inline-form" onSubmit={(event) => void addItem(event)}>
                <label>Tipo<select value={itemType} onChange={(event) => { setItemType(event.target.value as "service" | "part"); setItemReference(""); setItemCost("0"); setItemPrice("0"); }}><option value="service">Serviço</option><option value="part">Peça</option></select></label>
                {itemType === "part" && <button type="button" className="button secondary" disabled={!canEdit || saving} onClick={() => createPart(false)}>+ Cadastrar produto</button>}
                <label>{itemType === "part" ? "Peça do estoque" : "Serviço"}<select required value={itemReference} onChange={(event) => {
                  setItemReference(event.target.value);
                  const product = catalog.find(({ id }) => id === event.target.value);
                  const service = selectableServices.find(({ id }) => id === event.target.value);
                  if (product) { setItemCost(String(product.cost_price)); setItemPrice(String(product.sale_price)); }
                  if (service) { setItemCost("0"); setItemPrice(String(service.price)); }
                }}><option value="">Selecione</option>{itemType === "part" ? catalog.map((product) => <option value={product.id} key={product.id}>{product.name} · {product.sku} · estoque {product.stock}</option>) : selectableServices.map((service) => <option value={service.id} key={service.id}>{service.name}</option>)}</select></label>
                <label>Quantidade<input required type="number" min="0.01" step="0.01" value={itemQuantity} onChange={(event) => setItemQuantity(event.target.value)} /></label>
                <label>Custo unitário<input required type="number" min="0" step="0.01" value={itemCost} onChange={(event) => setItemCost(event.target.value)} /></label>
                <label>Preço unitário<input required type="number" min="0" step="0.01" value={itemPrice} onChange={(event) => setItemPrice(event.target.value)} /></label>
                <label>Desconto<input required type="number" min="0" step="0.01" value={itemDiscount} onChange={(event) => setItemDiscount(event.target.value)} /></label>
                <button className="button primary" type="submit" disabled={!canEdit}>Adicionar item</button>
              </form>
            </div>}

            {activeTab === "parts" && <div className="work-order-estimate">
              <h3>Peças solicitadas a fornecedores</h3>
              <div className="table-wrap"><table><thead><tr><th>PEÇA</th><th>FORNECEDOR</th><th>QTD.</th><th>CUSTO</th><th>PREVISÃO</th><th>STATUS</th><th>AÇÃO</th></tr></thead><tbody>
                {parts.map((part) => <tr key={part.id}>
                  <td>{part.description}</td><td>{part.supplier || "—"}</td><td>{part.quantity}</td>
                  <td>{brl(part.received_quantity ? part.received_amount : part.unit_cost * part.quantity)}
                    <small className="cell-sub">{part.received_quantity ? "Conferido" : "Previsto"}</small></td>
                  <td>{dateTime(part.expected_at)}</td>
                  <td>{part.status === "requested" ? "A comprar" : part.status === "ordered" ? `Recebidas ${part.received_quantity} de ${part.quantity}` : part.status === "received" ? "Recebida" : "Cancelada"}
                    {part.expected_at && new Date(part.expected_at) < new Date() && !["received", "cancelled"].includes(part.status) && <span className="work-order-overdue"> · atrasada</span>}</td>
                  <td><PartAction part={part} os={selectedOrder.os_number} supabase={supabase} products={catalog}
                    canPay={import.meta.env.VITE_FINANCE_DRAFT === "true" && ["admin","manager","finance"].includes(role)}
                    refresh={async () => {
                      await loadOrder(part.work_order_id);
                      setActiveTab("parts");
                      await Promise.all([refresh(), refreshAppData()]);
                      setNotice(part.status === "requested" ? "Compra registrada." : "Entrada confirmada e estoque atualizado.");
                    }} />
                    {canEdit && part.received_quantity > 0 && <>
                      <button type="button" className="text-button" onClick={() => {
                        const product = catalog.find((p) => p.id === part.product_id);
                        if (!product) return showError("Produto não localizado no estoque.");
                        setActiveTab("estimate");
                        if (items.some((item) => item.product_id === product.id)) {
                          setNotice("Esta peça já está no orçamento. Confira a quantidade e a baixa de estoque.");
                          return;
                        }
                        setItemType("part"); setItemReference(product.id); setItemQuantity("1");
                        setItemPrice(String(part.unit_price || product.sale_price)); setItemCost(String(part.unit_cost));
                        setItemDiscount("0");
                        setNotice("Confira os valores, adicione ao orçamento e use Dar baixa para registrar o consumo.");
                      }}>Usar na OS</button>
                      <ReturnPart part={part} supabase={supabase} refresh={refreshAppData} />
                    </>}
                  </td>
                </tr>)}
                {!parts.length && <tr><td colSpan={7}>Nenhuma peça solicitada.</td></tr>}
              </tbody></table></div>
              <form className="work-order-inline-form" onSubmit={(event) => void addRequestedPart(event)}>
                <label>Produto do estoque<select required value={partDraft.product_id} onChange={(event) =>
                  selectRequestedProduct(catalog.find(({ id }) => id === event.target.value))}>
                  <option value="">Selecione o produto</option>{catalog.map((product) => <option value={product.id} key={product.id}>{product.name} · {product.sku} · estoque {product.stock}</option>)}
                </select></label>
                <button type="button" className="button secondary" disabled={!canEdit || saving} onClick={() => createPart(true)}>+ Cadastrar produto</button>
                <PartSupplierField supabase={supabase} disabled={!canEdit || saving} value={partDraft.supplier}
                  onChange={supplier => setPartDraft(current => ({ ...current, supplier }))} />
                <label>Quantidade<input type="number" required min="1" step="1" value={partDraft.quantity} onChange={(event) => setPartDraft({ ...partDraft, quantity: event.target.value })} /></label>
                <label>Custo unitário<input type="number" required min="0" step="0.01" value={partDraft.unit_cost} onChange={(event) => setPartDraft({ ...partDraft, unit_cost: event.target.value })} /></label>
                <label>Preço unitário<input type="number" required min="0" step="0.01" value={partDraft.unit_price} onChange={(event) => setPartDraft({ ...partDraft, unit_price: event.target.value })} /></label>
                <label>Previsão<input type="date" value={partDraft.expected_at} onChange={(event) => setPartDraft({ ...partDraft, expected_at: event.target.value })} /></label>
                <button className="button primary" type="submit" disabled={!canEdit || saving}>Solicitar peça</button>
              </form>
              <p className="field-hint">Após a conferência, a peça permanece em estoque até você dar baixa na OS ou solicitar uma devolução.</p>
            </div>}

            {activeTab === "photos" && <div className="work-order-photos">
              <div className="work-order-photo-upload">
                <label>Etapa da foto<select value={photoStage} onChange={(event) => setPhotoStage(event.target.value as WorkOrderAttachment["photo_stage"])}>{Object.entries(photoStageNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
                <label>Face do aparelho<select value={photoFace} onChange={(event) => setPhotoFace(event.target.value as DeviceFace)}>{deviceFaces.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
                <label className="button secondary">Tirar foto<input type="file" accept="image/*" capture="environment" disabled={saving || !canEdit} onChange={(event) => { void addPhotos(event.currentTarget.files); event.currentTarget.value = ""; }} /></label>
                <label className="button secondary">Escolher fotos<input type="file" accept="image/*" multiple disabled={saving || !canEdit} onChange={(event) => { void addPhotos(event.currentTarget.files); event.currentTarget.value = ""; }} /></label>
                <small>Em celulares, “Tirar foto” solicita a câmera traseira. Fotos em armazenamento privado; máximo 10 MB por imagem.</small>
              </div>
              <div className="work-order-face-counts" aria-label="Fotos registradas por face do aparelho">{deviceFaces.filter(([face]) => face !== "other").map(([face, name]) => {
                const count = attachments.filter((attachment) => attachment.device_face === face).length;
                return <span key={face} className={count ? "has-photo" : ""}>{name}<strong>{count}</strong></span>;
              })}</div>
              <div className="work-order-photo-grid">{attachments.map((attachment) => <a href={attachment.signed_url} target="_blank" rel="noreferrer" key={attachment.id}><img src={attachment.signed_url} alt={`${attachment.file_name} — ${deviceFaces.find(([face]) => face === attachment.device_face)?.[1] ?? "Outra face"} — ${photoStageNames[attachment.photo_stage]}`} /><span>{attachment.file_name} · {deviceFaces.find(([face]) => face === attachment.device_face)?.[1] ?? "Outra face"} · {photoStageNames[attachment.photo_stage]}</span></a>)}</div>
              {!attachments.length && <p className="field-hint">Nenhuma foto anexada até o momento.</p>}
            </div>}

            {activeTab === "finance" && canViewFinance && <div className="work-order-estimate">
              <div className="work-order-total-strip"><span>Orçamento <strong>{brl(estimateTotal)}</strong></span><span>Recebido <strong>{brl(paidTotal)}</strong></span><span>A receber <strong>{brl(scheduledTotal)}</strong></span><span>Saldo sem previsão <strong>{brl(balanceDue)}</strong></span><span>Saldo total <strong>{brl(outstandingBalance)}</strong></span></div>
              <div className="table-wrap"><table><thead><tr><th>VENCIMENTO / RECEBIMENTO</th><th>FORMA</th><th>VALOR</th><th>PARCELA</th><th>STATUS</th><th>REFERÊNCIA</th><th></th></tr></thead><tbody>{payments.map((payment) => {
                const remaining = Math.round(Number(payment.amount) * 100) - Math.round(payment.settled_amount * 100);
                return <tr key={payment.id}><td>{remaining === 0 && payment.paid_at ? dateTime(payment.paid_at) : dateTime(payment.due_at)}</td><td>{paymentOptions.find(([value]) => value === payment.method)?.[1] ?? payment.method}</td><td>{brl(payment.amount)}{payment.settled_amount > 0 && remaining > 0 && <span className="field-hint"> · Saldo: {brl(remaining / 100)}</span>}</td><td>{payment.installment_number}/{payment.installments}</td><td>{remaining === 0 ? "Recebido" : payment.settled_amount > 0 ? "Parcial" : "Pendente"}</td><td>{payment.reference || "—"}</td><td>{remaining > 0 && (payment.settled_amount > 0 ? "Solicite a baixa no financeiro" : <button className="text-button" type="button" onClick={() => void markPaymentPaid(payment)}>Confirmar recebimento</button>)}</td></tr>;
              })}{!payments.length && <tr><td colSpan={7}>Nenhum pagamento ou parcela registrada.</td></tr>}</tbody></table></div>
              {balanceDue === 0 ? <strong>{estimateTotal > 0 && outstandingBalance === 0 ? "OS quitada" : "Sem saldo para novo lançamento"}</strong> : <>
              {advance && <div className="work-order-approval-row"><strong>Recebimento antecipado</strong>
                <button type="button" className="button" onClick={() => setAdvance(false)}>Voltar ao lançamento normal</button></div>}
              <form className="work-order-inline-form" onSubmit={(event) => void addPayment(event)}>
                <label>Valor a lançar<input required type="number" min="0.01" step="0.01" max={balanceDue} value={paymentDraft.amount} onChange={(event) => setPaymentDraft({ ...paymentDraft, amount: event.target.value })} /></label>
                <label>Forma<select value={paymentDraft.method} onChange={(event) => setPaymentDraft({ ...paymentDraft, method: event.target.value })}>{paymentOptions.filter(([key]) => !advance || ["pix", "cash", "debit_card"].includes(key)).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
                {!advance && <label>Parcelas<input type="number" min="1" max="36" value={paymentDraft.installments} onChange={(event) => setPaymentDraft({ ...paymentDraft, installments: event.target.value })} /></label>}
                {["credit_card", "boleto", "store_credit"].includes(paymentDraft.method) && <label>Primeiro vencimento<input required type="date" min={localDateInputValue(new Date())} value={paymentDraft.first_due_date} onChange={(event) => setPaymentDraft({ ...paymentDraft, first_due_date: event.target.value })} /></label>}
                <label>Referência<input value={paymentDraft.reference} onChange={(event) => setPaymentDraft({ ...paymentDraft, reference: event.target.value })} /></label>
                <button type="submit" className="button primary" disabled={saving || !canViewFinance || !balanceDue}>{advance ? "Confirmar recebimento antecipado" : "Registrar pagamento / parcelas"}</button>
              </form>
              </>}
              <p className="field-hint">Boleto, fiado e crédito parcelado criam parcelas com vencimento. A confirmação de cada parcela atualiza o saldo recebido da OS.</p>
            </div>}

            {activeTab === "warranty" && <div className="work-order-estimate">
              <div className="work-order-summary-grid">
                <section><h3>Status de entrega</h3><strong>{selectedOrder.delivery_status === "in_service" ? "Em assistência" : selectedOrder.delivery_status === "pickup_ready" ? "Aguardando retirada" : "Entregue"}</strong><span>{selectedOrder.delivered_at ? `Retirada em ${dateTime(selectedOrder.delivered_at)}` : "Sem retirada registrada"}</span></section>
                <section><h3>Garantia</h3><strong>{selectedOrder.warranty_months === null ? "Não definida" : `${selectedOrder.warranty_months} meses`}</strong><span>{selectedOrder.completed_at && selectedOrder.warranty_months !== null ? `A partir de ${dateTime(selectedOrder.completed_at)}` : "Definida ao finalizar o reparo"}</span></section>
              </div>
              <div className="work-order-form-grid">
                <label>Etapa de entrega<select value={selectedOrder.delivery_status} disabled={!canEdit} onChange={(event) => {
                  if (event.target.value === "delivered") {
                    showError("Use Confirmar entrega para registrar responsável, conferência e assinatura digital.");
                    return;
                  }
                  void saveOrder({ delivery_status: event.target.value as WorkOrder["delivery_status"] }, "Etapa de entrega atualizada.");
                }}><option value="in_service">Em assistência</option><option value="pickup_ready">Aguardando retirada</option><option value="delivered" disabled>Entregue — confirmar abaixo</option></select></label>
                <label>Responsável pela retirada<input value={deliveryPerson || selectedOrder.delivered_to || ""} disabled={!canEdit} onChange={(event) => setDeliveryPerson(event.target.value)} /></label>
                <fieldset className="span-all"><legend>Conferência dos acessórios na retirada</legend>{selectedOrder.accessories.length ? selectedOrder.accessories.map((accessory) => <label className="work-order-check" key={accessory}><input type="checkbox" disabled={!canEdit} checked={deliveryAccessories.includes(accessory)} onChange={(event) => setDeliveryAccessories(event.target.checked ? [...deliveryAccessories, accessory] : deliveryAccessories.filter((item) => item !== accessory))} />{accessory}</label>) : <span className="field-hint">A OS foi recebida sem acessórios.</span>}</fieldset>
                <div className="span-all"><span className="work-order-signature-label">Assinatura digital — assine no quadro</span><canvas ref={signatureCanvasRef} className="work-order-signature-canvas" width={600} height={150} onPointerDown={startSignature} onPointerMove={drawSignature} onPointerUp={finishSignature} onPointerCancel={finishSignature} /><div className="work-order-form-actions"><button type="button" className="button secondary" onClick={clearSignature}>Limpar assinatura</button>{selectedOrder.delivery_signature?.startsWith("data:image/") && <span className="field-hint">Há uma assinatura salva anteriormente.</span>}</div></div>
                <div className="work-order-form-actions span-all"><button type="button" className="button secondary" disabled={!canEdit || !deliveryPerson.trim() || !(signature || selectedOrder.delivery_signature) || !selectedOrder.accessories.every((accessory) => deliveryAccessories.includes(accessory))} onClick={() => void saveOrder({ delivery_status: "delivered", delivered_to: deliveryPerson.trim(), delivery_signature: signature || selectedOrder.delivery_signature || "", delivered_at: new Date().toISOString(), delivery_accessories: deliveryAccessories }, "Retirada registrada.")}>Confirmar entrega</button><button type="button" className="button secondary" onClick={() => showPrintDocument("warranty")}>Imprimir termo de garantia</button><button type="button" className="button secondary" onClick={() => showPrintDocument("delivery")}>Comprovante de entrega</button></div>
                <div className="work-order-section-divider span-all"><h3>Retorno em garantia</h3><p>Abra uma nova OS vinculada à original para manter o histórico separado.</p></div>
                <button type="button" className="button secondary" onClick={() => {
                  setCustomerMode("existing");
                  setNewCustomerDraft({ name: "", phone: "", customer_type: "individual", tax_id: "" });
                  setDraft({ ...newDraft(), due_at: defaultWorkOrderDeadline(), customer_id: selectedOrder.customer_id, device_type: selectedOrder.device_type, brand: selectedOrder.brand, model: selectedOrder.model, color: selectedOrder.color, imei: selectedOrder.imei ?? "", serial_number: selectedOrder.serial_number ?? "", return_of_order_id: selectedOrder.id, reported_issue: `Retorno relacionado à OS #${selectedOrder.os_number}: ` });
                  setCreateStep(0); setIntakePhotos({}); setDeviceSecret(""); setImeiCheck(""); setImeiAcknowledged(false);
                  setSelectedOrder(null);
                  setShowCreate(true);
                }}>Abrir OS de retorno</button>
              </div>
            </div>}

            {activeTab === "history" && <ol className="work-order-timeline">{events.map((entry) => <li key={entry.id}><span className="timeline-dot" /><div><strong>{entry.title}</strong><time>{dateTime(entry.created_at)}</time>{entry.actor_id && <small>{team.find((member) => member.id === entry.actor_id)?.full_name ?? "Usuário da equipe"}</small>}</div></li>)}{!events.length && <li>O histórico será registrado automaticamente nesta OS.</li>}</ol>}
          </div>
          {printDocument === "label" && <div className="work-order-print-document work-order-print-label">
              {orderQr && <img className="work-order-print-qr" src={orderQr} alt={`QR Code de identificação da OS ${selectedOrder.os_number}`} />}
              <h1>OS #{selectedOrder.os_number}</h1>
              <p>{selectedOrder.customer_name}</p>
              <p>{[selectedOrder.device_type, selectedOrder.brand, selectedOrder.model].filter(Boolean).join(" · ")}</p>
          </div>}
        </section>
      ) : showCreate ? (
        <section className="panel work-order-create">
          <div className="panel-heading"><div><h2>Nova ordem de serviço</h2><p>Preencha os dados em três etapas.</p></div><button className="button secondary" type="button" disabled={saving || brandSaving} onClick={() => { setShowCreate(false); setDeviceSecret(""); setIntakePhotos({}); setCreateStep(0); setShowBrandForm(false); setNewBrand(""); setImeiCheck(""); setImeiAcknowledged(false); }}>Cancelar</button></div>
          <form onSubmit={(event) => void createOrder(event)}>
            <ol className="work-order-steps" aria-label="Etapas do cadastro">{["Cliente", "Aparelho e fotos", "Defeitos"].map((label, index) => <li key={label} aria-current={createStep === index ? "step" : undefined} className={createStep === index ? "active" : ""}><span>{index + 1}</span>{label}</li>)}</ol>
            <div className="work-order-form-grid">
              {createStep === 0 && <div className="work-order-customer-entry span-all">
                <div className="work-order-customer-mode" role="group" aria-label="Cadastro de cliente da ordem">
                  <button type="button" className={customerMode === "existing" ? "active" : ""} aria-pressed={customerMode === "existing"} onClick={() => setCustomerMode("existing")}>Selecionar cliente cadastrado</button>
                  <button type="button" className={customerMode === "new" ? "active" : ""} aria-pressed={customerMode === "new"} onClick={() => setCustomerMode("new")}>Cadastrar cliente agora</button>
                </div>
                {customerMode === "existing"
                  ? <div className="work-order-new-customer">
                    <label>Tipo de documento<select value={customerDocumentKind} onChange={(event) => { setCustomerDocumentKind(event.target.value as CustomerKind); setCustomerDocument(""); }}><option value="individual">CPF</option><option value="company">CNPJ</option></select></label>
                    <label>Buscar por documento<CustomerDocumentInput supabase={supabase} kind={customerDocumentKind} value={customerDocument} onChange={setCustomerDocument}
                      onFound={(customer) => { setDraft((current) => ({ ...current, customer_id: customer.id })); void refreshAppData(); }} /></label>
                    <label>Cliente<select required value={draft.customer_id} onChange={(event) => {
                      const customer = customers.find((item) => item.id === event.target.value);
                      setDraft({ ...draft, customer_id: event.target.value });
                      if (customer && !hasValidCustomerDocument(customer)) setCustomerToUpdate(customer);
                    }}><option value="">Selecione um cliente cadastrado</option>{customers.filter((customer) => customer.is_active).map((customer) => <option value={customer.id} key={customer.id}>{customer.name} · {customer.phone}</option>)}</select></label>
                  </div>
                  : <div className="work-order-new-customer">
                    <label>Tipo de pessoa<select value={newCustomerDraft.customer_type} onChange={(event) => setNewCustomerDraft({ ...newCustomerDraft, customer_type: event.target.value as CustomerKind, tax_id: "" })}><option value="individual">Pessoa física</option><option value="company">Pessoa jurídica</option></select></label>
                    <label>{newCustomerDraft.customer_type === "company" ? "CNPJ" : "CPF"}<CustomerDocumentInput supabase={supabase} required kind={newCustomerDraft.customer_type} value={newCustomerDraft.tax_id}
                      onChange={(value) => setNewCustomerDraft({ ...newCustomerDraft, tax_id: value })}
                      onFound={(customer) => { setCustomerMode("existing"); setDraft((current) => ({ ...current, customer_id: customer.id })); void refreshAppData(); }} /></label>
                    <label>Nome do cliente<input required maxLength={120} autoComplete="name" value={newCustomerDraft.name} onChange={(event) => setNewCustomerDraft({ ...newCustomerDraft, name: event.target.value })} /></label>
                    <label>Telefone / WhatsApp<input required type="tel" maxLength={30} autoComplete="tel" value={newCustomerDraft.phone} onChange={(event) => setNewCustomerDraft({ ...newCustomerDraft, phone: event.target.value })} /></label>
                    <p className="field-hint">O cliente e a OS serão salvos juntos. Se a abertura da OS falhar, o cadastro do cliente também será desfeito.</p>
                  </div>}
              </div>}
              {createStep === 1 && <>
              <label>Tipo de equipamento<select value={draft.device_type} disabled={brandSaving} onChange={(event) => { setDraft({ ...draft, device_type: event.target.value }); setImeiCheck(""); setImeiAcknowledged(false); }}>{["Celular", "Computador", "Notebook", "Tablet", "Outro"].map((item) => <option key={item}>{item}</option>)}</select></label>
              {draft.device_type === "Celular" ? <div className="work-order-brand-entry">
                <label>Marca<select value={draft.brand} disabled={brandsLoading || Boolean(brandsError) || brandSaving} onChange={(event) => setDraft({ ...draft, brand: event.target.value })}>
                  <option value="">{brandsLoading ? "Carregando marcas..." : "Selecione uma marca"}</option>
                  {draft.brand && !brands.some((brand) => brand.name === draft.brand) && <option value={draft.brand}>{draft.brand} (marca da OS)</option>}
                  {brands.map((brand) => <option value={brand.name} key={brand.id}>{brand.name}</option>)}
                </select></label>
                {brandsError && <div className="work-order-brand-error" role="alert">{brandsError} <button type="button" className="text-button" onClick={() => void loadBrands()}>Tentar novamente</button></div>}
                <button type="button" className="button secondary" disabled={brandsLoading || Boolean(brandsError) || brandSaving || !canEdit} onClick={() => setShowBrandForm(!showBrandForm)}>{showBrandForm ? "Fechar cadastro" : "+ Cadastrar marca"}</button>
                {showBrandForm && <div className="work-order-brand-form">
                  <label>Nome da marca<input maxLength={120} value={newBrand} onChange={(event) => setNewBrand(event.target.value)} placeholder="Ex.: Samsung" /></label>
                  <button type="button" className="button secondary" disabled={brandSaving} onClick={() => void createBrand()}>{brandSaving ? "Salvando..." : "Salvar marca"}</button>
                </div>}
              </div> : <label>Marca<input value={draft.brand} onChange={(event) => setDraft({ ...draft, brand: event.target.value })} /></label>}
              <label>Modelo *<input required value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })} /></label>
              <label>Cor *<input required value={draft.color} onChange={(event) => setDraft({ ...draft, color: event.target.value })} /></label>
              <label>IMEI<input inputMode="numeric" maxLength={20} value={draft.imei} onChange={(event) => { setDraft({ ...draft, imei: event.target.value }); setImeiCheck(""); setImeiAcknowledged(false); }} /></label>
              <label>Número de série<input value={draft.serial_number} onChange={(event) => setDraft({ ...draft, serial_number: event.target.value })} /></label>
              {draft.device_type === "Celular" && draft.imei.trim() && <div className="span-all work-order-imei-check">
                <h3>Consulta manual do IMEI</h3>
                <p>O site exige reCAPTCHA. Copie os 14 primeiros dígitos, abra o site e faça a consulta. O resultado deve ser informado pela equipe; o sistema não o verifica automaticamente.</p>
                <div className="work-order-imei-actions">
                  <button className="button secondary" type="button" disabled={!imeiForConsulta(draft.imei)} onClick={() => {
                    const imei = imeiForConsulta(draft.imei);
                    if (!imei) return;
                    if (!navigator.clipboard) {
                      showError("Não foi possível copiar o IMEI. Copie os 14 primeiros dígitos manualmente.");
                      return;
                    }
                    void navigator.clipboard.writeText(imei).then(() => setNotice("Os 14 primeiros dígitos do IMEI foram copiados.")).catch(() => showError("Não foi possível copiar o IMEI. Copie os 14 primeiros dígitos manualmente."));
                  }}>Copiar IMEI</button>
                  <a className="button secondary" href="https://www.consultaaparelhoimpedido.com.br/public-web/welcome" target="_blank" rel="noopener noreferrer">Abrir site de consulta</a>
                </div>
                {!imeiForConsulta(draft.imei) && <p>Para consultar, informe 14 ou 15 dígitos numéricos. Se não for possível, registre a situação abaixo.</p>}
                <label>Resultado informado pela equipe<select value={imeiCheck} onChange={(event) => { setImeiCheck(event.target.value as ImeiCheckStatus); setImeiAcknowledged(false); }}>
                  <option value="">Selecione o resultado</option>
                  {Object.entries(imeiCheckLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>
                {imeiCheck && imeiCheck !== "clear" && <div className="work-order-imei-warning" role="alert">
                  <p>{imeiCheck === "blocked" ? "Atenção: foi informado impedimento para este IMEI." : "Atenção: a situação do IMEI não foi confirmada."}</p>
                  <label className="work-order-check"><input type="checkbox" checked={imeiAcknowledged} onChange={(event) => setImeiAcknowledged(event.target.checked)} />Estou ciente e desejo continuar mesmo assim.</label>
                </div>}
                <p>A consulta indica bloqueios informados por perda, roubo, furto ou extravio; não comprova toda a procedência do aparelho.</p>
              </div>}
              <div className="span-all work-order-access-metadata">
                <h3>Acesso seguro ao aparelho</h3>
                <div className="work-order-access-fields">
                  <label>Tipo de bloqueio<select value={draft.device_unlock_type} onChange={(event) => { setDeviceSecret(""); setDraft({ ...draft, device_unlock_type: event.target.value as DeviceUnlockType }); }}>{deviceUnlockOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
                  <label>iPhone / iCloud — status<select value={draft.icloud_status} onChange={(event) => setDraft({ ...draft, icloud_status: event.target.value as ICloudStatus })}>{iCloudStatusOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
                  <label className="work-order-check span-all"><input type="checkbox" checked={draft.device_unlock_authorized} onChange={(event) => setDraft({ ...draft, device_unlock_authorized: event.target.checked })} />Cliente autoriza o registro da senha e o desbloqueio para testes</label>
                  {draft.device_unlock_type === "alphanumeric" && <label>Senha do aparelho<input type="password" autoComplete="new-password" maxLength={200} value={deviceSecret} onChange={(event) => setDeviceSecret(event.target.value)} /></label>}
                  {draft.device_unlock_type === "pattern" && <div><span className="work-order-signature-label">Desenhe o padrão ou selecione os pontos em ordem</span><PatternInput value={deviceSecret} onChange={setDeviceSecret} /></div>}
                </div>
                <p className="field-hint">A senha do aparelho fica restrita a administradores, gerentes e ao técnico responsável e é removida na entrega. Não registre a senha do iCloud.</p>
              </div>
              <fieldset className="work-order-options"><legend>Acessórios recebidos</legend>{accessoriesOptions.map((item) => <label className="work-order-check" key={item}><input type="checkbox" checked={draft.accessories.includes(item)} onChange={(event) => setDraft({ ...draft, accessories: event.target.checked ? [...draft.accessories, item] : draft.accessories.filter((entry) => entry !== item) })} />{item}</label>)}</fieldset>
              <fieldset className="work-order-options"><legend>Estado físico</legend>{conditionOptions.map((item) => <label className="work-order-check" key={item}><input type="checkbox" checked={draft.physical_condition.includes(item)} onChange={(event) => setDraft({ ...draft, physical_condition: event.target.checked ? [...draft.physical_condition, item] : draft.physical_condition.filter((entry) => entry !== item) })} />{item}</label>)}</fieldset>
              <div className="span-all work-order-section-divider"><h3>Fotos do aparelho</h3>
                {photoPolicy.error ? <p role="alert">{photoPolicy.error} Por segurança, as seis fotos serão exigidas até a consulta funcionar.{" "}
                  <button type="button" className="text-button" onClick={photoPolicy.retry}>Tentar novamente</button></p> :
                  <p>{photoPolicy.optional === null ? "Consultando regra de fotos…" : photoPolicy.optional
                    ? "Fotos opcionais. Você pode avançar sem fotos ou anexar apenas as disponíveis."
                    : "Fotografe as seis faces indicadas para avançar."} Cada imagem deve ter até 10 MB.</p>}
              </div>
              <div className="span-all"><IntakePhotos photos={intakePhotos} onChange={(face, file) => {
                if (file && (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024)) { showError("Selecione uma imagem de até 10 MB."); return; }
                setIntakePhotos((current) => ({ ...current, [face]: file }));
              }} /></div>
              </>}
              {createStep === 2 && <>
              <label>Prioridade<select value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value as Priority })}>{Object.entries(priorityNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label>Prazo previsto
                <input type="datetime-local" value={draft.due_at}
                  onChange={(event) => setDraft({ ...draft, due_at: event.target.value })}
                  onBlur={() => setDraft(current => ({ ...current, due_at: normalizeWorkOrderDeadline(current.due_at) }))} />
                <span className="field-hint">Segunda a sexta, das 09:00 às 18:00. Fora desse horário, o prazo passa para a próxima abertura.</span>
              </label>
              <label>Técnico responsável<select value={draft.technician_id} onChange={(event) => setDraft({ ...draft, technician_id: event.target.value })}><option value="">Atribuir depois</option>{team.filter((member) => ["technician", "admin", "manager"].includes(member.role)).map((member) => <option value={member.id} key={member.id}>{member.full_name}</option>)}</select></label>
              <label className="span-all">Descrição detalhada do defeito informado<textarea required maxLength={4000} placeholder="Descreva o problema, quando começou e em quais condições acontece." value={draft.reported_issue} onChange={(event) => setDraft({ ...draft, reported_issue: event.target.value })} /></label>
              <label className="span-all">Observações internas<textarea value={draft.internal_notes} onChange={(event) => setDraft({ ...draft, internal_notes: event.target.value })} /></label>
              <label className="work-order-check"><input type="checkbox" checked={draft.authorize_diagnosis} onChange={(event) => setDraft({ ...draft, authorize_diagnosis: event.target.checked })} />Cliente autoriza diagnóstico inicial</label>
              <label className="work-order-check"><input type="checkbox" checked={draft.authorize_data_access} onChange={(event) => setDraft({ ...draft, authorize_data_access: event.target.checked })} />Cliente autoriza acesso a dados necessários</label>
              </>}
              <div className="work-order-form-actions span-all">
                {createStep > 0 && <button className="button secondary" type="button" disabled={saving || brandSaving} onClick={() => { setError(""); setCreateStep(createStep - 1); }}>Voltar</button>}
                {createStep < 2 ? <button className="button primary" type="button" disabled={brandSaving} onClick={() => {
                  if (createStep === 0 ? validateCustomer() : validateDevice()) { setError(""); setCreateStep(createStep + 1); }
                }}>Próxima etapa</button> : <button className="button primary" type="submit" disabled={saving || !canEdit}>{saving ? "Abrindo OS e enviando fotos…" : "Abrir ordem e gerar comprovante"}</button>}
              </div>
            </div>
          </form>
        </section>
      ) : (
        <>
          <div className="work-order-kpis">
            {statuses.map((status) => <button type="button" className={`work-order-kpi status-kpi ${status}`} key={status} onClick={() => { setStatusFilter(statusFilter === status ? "all" : status); setPickupOnly(false); setOverdueOnly(false); }}><small><StatusDot tone={status} />{statusNames[status]}</small><strong>{dashboard.status_counts[status] ?? 0}</strong></button>)}
            <button type="button" className="work-order-kpi overdue-kpi" onClick={() => { setOverdueOnly(!overdueOnly); setStatusFilter("all"); setPickupOnly(false); }}><small>Atrasadas</small><strong>{dashboard.overdue}</strong></button>
            <button type="button" className="work-order-kpi urgent-kpi" onClick={() => { setPriorityFilter(priorityFilter === "urgent" ? "all" : "urgent"); setOverdueOnly(false); setPickupOnly(false); }}><small>Urgentes</small><strong>{dashboard.urgent}</strong></button>
            <button type="button" className="work-order-kpi pickup-kpi" onClick={() => { setPickupOnly(!pickupOnly); setStatusFilter("all"); setOverdueOnly(false); }}><small>Aguardando retirada</small><strong>{dashboard.waiting_pickup}</strong></button>
            {canViewFinance ? <>
              <div className="work-order-kpi"><small>Faturamento do mês</small><strong>{brl(dashboard.month_revenue)}</strong></div>
              <div className="work-order-kpi"><small>Lucro bruto do mês</small><strong>{brl(dashboard.month_profit)}</strong></div>
              <div className="work-order-kpi"><small>Ticket médio</small><strong>{brl(dashboard.average_ticket)}</strong></div>
            </> : <div className="work-order-kpi work-order-restricted"><small>Indicadores financeiros</small><strong>Acesso restrito</strong></div>}
          </div>

          <section className="panel work-order-report">
            <div className="panel-heading"><div><h2>Produtividade técnica do mês</h2><p>Ordens finalizadas no mês atual, por técnico responsável.</p></div></div>
            {Object.keys(dashboard.technician_completed).length ? <ul>{Object.entries(dashboard.technician_completed).sort((a, b) => b[1] - a[1]).map(([technicianId, count]) => <li key={technicianId}><span>{team.find((member) => member.id === technicianId)?.full_name ?? "Técnico não identificado"}</span><strong>{count} {count === 1 ? "ordem" : "ordens"}</strong></li>)}</ul> : <p className="field-hint">Nenhuma OS finalizada por técnico neste mês.</p>}
          </section>

          <section className="panel work-order-list">
            <div className="panel-heading"><div><h2>Ordens de serviço <span className="heading-count">{filteredOrders.length}</span></h2><p>Fila ordenada por prioridade e prazo mais próximo.</p></div><button className="button primary" type="button" onClick={() => {
              const due_at = defaultWorkOrderDeadline();
              setDraft(current => ({ ...current, due_at }));
              setShowCreate(true);
              setCreatedLink("");
              setCreateStep(0);
             }} disabled={!canEdit}>+ Nova OS</button></div>
            <div className="work-order-filters">
              <input type="search" placeholder="OS, cliente, telefone, equipamento ou defeito" value={query} onChange={(event) => setQuery(event.target.value)} />
              <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as WorkOrderStatus | "all"); setPickupOnly(false); }}><option value="all">Todos os status</option>{statuses.map((status) => <option key={status} value={status}>{statusNames[status]}</option>)}</select>
              <select value={priorityFilter} onChange={(event) => { setPriorityFilter(event.target.value as Priority | "all"); setPickupOnly(false); }}><option value="all">Todas as prioridades</option>{Object.entries(priorityNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>
              <label className="work-order-check"><input type="checkbox" checked={overdueOnly} onChange={(event) => setOverdueOnly(event.target.checked)} />Atrasadas</label>
              <div className="work-order-view-switch"><button type="button" className={view === "table" ? "active" : ""} onClick={() => setView("table")}>Tabela</button><button type="button" className={view === "kanban" ? "active" : ""} onClick={() => setView("kanban")}>Kanban</button></div>
            </div>
            {ordersLoading ? <div className="loading-inline">Carregando ordens de serviço…</div> : !filteredOrders.length ? <div className="empty-state"><h3>Nenhuma OS encontrada</h3><p>Cadastre uma ordem ou ajuste os filtros.</p></div> : view === "kanban" ? (
              <div className="work-order-kanban">{statuses.map((status) => <section key={status}><h3><b><StatusDot tone={status} />{statusNames[status]}</b> <span>{filteredOrders.filter((order) => order.status === status).length}</span></h3>{filteredOrders.filter((order) => order.status === status).map(displayOrder)}</section>)}</div>
            ) : <div className="table-wrap"><table className="work-order-table"><thead><tr><th>OS / ENTRADA</th><th>CLIENTE</th><th>EQUIPAMENTO / DEFEITO</th><th>TÉCNICO</th><th>PRIORIDADE</th><th>STATUS</th><th>PRAZO</th><th>VALOR</th><th></th></tr></thead><tbody>
              {filteredOrders.map((order) => {
                const overdue = Boolean(order.due_at && new Date(order.due_at) < new Date() && !["completed", "no_repair"].includes(order.status));
                const technician = team.find((member) => member.id === order.technician_id)?.full_name ?? "Não atribuído";
                return <tr key={order.id} className={overdue ? "is-overdue" : ""} onClick={() => void loadOrder(order.id)}>
                  <td><strong>#{order.os_number}</strong><small>{dateTime(order.created_at)}</small></td><td><strong>{order.customer_name}</strong><small>{order.customer_phone}</small></td>
                  <td><strong>{[order.device_type, order.brand, order.model].filter(Boolean).join(" · ")}</strong><small>{order.reported_issue}</small></td><td>{technician}</td>
                  <td><span className={`priority-pill ${order.priority}`}>{priorityNames[order.priority]}</span></td><td><div className="os-status-select"><StatusDot tone={statusTone(order)} /><select aria-label={`Status da OS ${order.os_number}`} value={order.status} disabled={!canEdit || saving} onClick={(event) => event.stopPropagation()} onChange={async (event) => {
                    const status = event.target.value as WorkOrderStatus;
                    if (status === "completed" && !await confirmCompletion(order)) return;
                    void supabase.from("work_orders").update(status === "completed" ? { status, delivery_status: "pickup_ready" } : { status }).eq("id", order.id).then(({ error: updateError }) => updateError ? showError(`Não foi possível alterar o status: ${updateError.message}`) : void refresh()); }}><option value="pending">Pendente</option><option value="parts_requested">Peças solicitadas</option><option value="repair_started">Reparo iniciado</option><option value="no_repair">Sem reparo</option><option value="completed">{statusTone(order)==="billed"?"Finalizado e faturado":"Finalizado"}</option></select></div></td>
                  <td className={overdue ? "work-order-overdue" : ""}>{dateTime(order.due_at)}</td><td>{dashboard.order_totals[order.id] === undefined ? "—" : brl(dashboard.order_totals[order.id])}</td><td><button className="text-button" type="button" onClick={(event) => { event.stopPropagation(); void loadOrder(order.id); }}>Abrir</button></td>
                </tr>;
              })}
            </tbody></table></div>}
          </section>

          {canManageTeam && <section className="panel work-order-access">
            <div className="panel-heading"><div><h2>Funções e permissões da OS</h2><p>Administrador/gerente define se cada usuário atua como atendente, técnico ou financeiro.</p></div></div>
            <div className="table-wrap"><table><thead><tr><th>USUÁRIO</th><th>FUNÇÃO ATUAL</th><th>PERMISSÃO OS</th></tr></thead><tbody>{team.map((member) => <tr key={member.id}><td>{member.full_name || "Usuário"}</td><td>{member.role}</td><td><select value={["attendant", "sales", "staff"].includes(member.role) ? "attendant" : member.role} disabled={member.id === userId || (role !== "admin" && member.role === "admin")} onChange={(event) => void assignRole(member, event.target.value)}><option value="admin" disabled={role !== "admin"}>Administrador</option><option value="manager">Gerente</option><option value="attendant">Atendente</option><option value="technician">Técnico</option><option value="finance">Financeiro</option></select></td></tr>)}</tbody></table></div>
          </section>}
        </>
      )}
    </div>
  );
}

export function PublicWorkOrderTracking({ supabase, token }: { supabase: SupabaseClient; token: string }) {
  const [record, setRecord] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    supabase.rpc("get_public_work_order_status", { p_token: token }).then(({ data, error: trackingError }) => {
      if (!active) return;
      if (trackingError) setError(`Não foi possível consultar a OS: ${trackingError.message}`);
      else if (typeof data === "object" && data !== null) setRecord(data as Record<string, unknown>);
      setLoading(false);
    });
    return () => { active = false; };
  }, [supabase, token]);
  const publicEvents = record && Array.isArray(record.events)
    ? record.events.filter((event): event is { title: string; created_at: string } =>
      typeof event === "object" && event !== null
      && "title" in event && typeof event.title === "string"
      && "created_at" in event && typeof event.created_at === "string")
    : [];
  return (
    <main className="public-tracking">
      <div className="public-tracking-card">
        <span className="eyebrow">PLACETECH SOLUÇÕES EM TECNOLOGIA</span>
        <h1>Acompanhamento de serviço</h1>
        {loading ? <p>Consultando sua ordem…</p> : error ? <div className="alert error">{error}</div> : record ? <>
          <h2>OS #{String(record.os_number)}</h2>
          <p>{String(record.device_type ?? "")} {[record.brand, record.model].filter(Boolean).map(String).join(" ")}</p>
          <div className="public-tracking-status">{String(record.status ?? "") === "completed" ? "Finalizado" : String(record.status ?? "") === "repair_started" ? "Reparo iniciado" : String(record.status ?? "") === "parts_requested" ? "Peças solicitadas" : String(record.status ?? "") === "no_repair" ? "Sem reparo" : "Pendente"}</div>
          <p>Etapa de retirada: {String(record.delivery_status ?? "") === "pickup_ready" ? "Aguardando retirada" : String(record.delivery_status ?? "") === "delivered" ? "Entregue" : "Em assistência"}</p>
          <p>Prazo previsto: {record.due_at ? dateTime(String(record.due_at)) : "A confirmar"}</p>
          <ol className="work-order-timeline">{publicEvents.map((entry, index) => <li key={`${entry.created_at}-${index}`}><span className="timeline-dot" /><div><strong>{entry.title}</strong><time>{dateTime(entry.created_at)}</time></div></li>)}</ol>
        </> : <p>Link inválido ou expirado.</p>}
      </div>
    </main>
  );
}
