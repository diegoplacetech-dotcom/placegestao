import "./checkout-document.css";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PurchaseProduct } from "./purchase";
import { ProductPurchaseHistory } from "./ProductPurchaseHistory";
import { CatalogLink, Storefront } from "./Storefront";
import { CatalogEditor, saveGallery, type CatalogFields } from "./CatalogEditor";
import { readVariants, priceIssue } from "./catalog-prices";
import { createClient, Session, SupabaseClient } from "@supabase/supabase-js";
import { PublicWorkOrderTracking, WorkOrders } from "./WorkOrders";
import { CustomerDocumentInput, CustomerDocumentUpdate, CustomerReference } from "./CustomerDocument";
import { Customer, CustomerDetails } from "./CustomerDetails";
import { NfeDrafts } from "./NfeDrafts";
import { Purchases } from "./Purchases";
import { Suppliers } from "./Suppliers";
import { Finance } from "./FinancePage";
import { ProductImageEditor, ProductImagePicker, ProductThumbnail, useProductImageUrls } from "./ProductImages";
import { saveProductImage, validateProductImage } from "./product-image";
import { CustomerKind, documentDigits, formatTaxId, hasValidCustomerDocument, isValidCnpj, isValidCpf, normalizeTaxId } from "./customer-document";
import { mergeReceivableBalances } from "./finance";
import { CreateTeamUser, PasswordSetup, pendingPasswordRole } from "./TeamAccess";
import { formatPostalCode, lookupPostalCode, PostalAddress } from "./postal-code";
import { CustomerSearchField, matchesCustomer } from "./customer-search";
import { lookupCompany } from "./company-lookup";
import { CompanySettings } from "./CompanySettings";
import { WorkOrderSettings } from "./WorkOrderSettings";
import { PartPurchases } from "./PartPurchases";
import { RoleDashboard } from "./RoleDashboard";
import { SupplierCredits } from "./SupplierCredits";
import { printReceipt, receiptDate } from "./Receipt";

declare global {
  interface ImportMetaEnv {
    readonly VITE_SUPABASE_URL?: string;
    readonly VITE_SUPABASE_ANON_KEY?: string;
    readonly VITE_FINANCE_DRAFT?: string;
  }
  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

type Page = "Visão geral" | "Clientes" | "Fornecedores" | "Ordens de Serviço" | "Serviços" | "Estoque" | "Compras" | "Financeiro" | "Equipe" | "PDV" | "NF-e" | "Configurações";
type PaymentMethod = "cash" | "pix" | "debit_card" | "credit_card" | "boleto" | "store_credit";
type CustomerDraftField = Exclude<keyof CustomerDraft, "customer_type">;
type CustomerDraft = {
  customer_type: CustomerKind;
  name: string;
  trade_name: string;
  tax_id: string;
  state_registration: string;
  municipal_registration: string;
  icms_registration_status: string;
  phone: string;
  email: string;
  postal_code: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  ibge_code: string;
};
type CnpjLookup = { status: "idle" | "loading" | "success" | "error"; message: string };
type Product = CatalogFields & {
  id: string;
  version: number;
  name: string;
  image_path: string | null;
  sku: string;
  category: string;
  stock: number;
  min_stock: number;
  sale_price: number;
  cost_price: number;
  barcode: string | null;
  brand: string | null;
  model: string | null;
  unit: string;
  tax_unit: string;
  tax_conversion_factor: number;
  ncm: string | null;
  cest: string | null;
  icms_origin: number | null;
  icms_cst: string | null;
  icms_csosn: string | null;
  ipi_cst: string | null;
  pis_cst: string | null;
  cofins_cst: string | null;
  ibs_cbs_cst: string | null;
  cclasstrib: string | null;
};
type Service = {
  id: string;
  name: string;
  price: number;
};
type Profile = {
  id: string;
  full_name: string;
  role: string;
  created_at: string;
};
type Sale = {
  id: string;
  sale_number: number;
  sale_type: "pdv" | "nfce";
  customer_name: string | null;
  total_amount: number;
  payment_status: "paid" | "partial" | "pending";
  nfce_status: "not_requested" | "awaiting_provider" | "processing" | "authorized" | "rejected" | "cancelled";
  created_at: string;
};
type Receivable = {
  id: string;
  sale_number: number;
  customer_name: string;
  installment_number: number;
  amount: number;
  financial_amount: number;
  settled_amount: number;
  due_date: string;
};
type CartItem = { product_id: string; quantity: number };
type PaymentDraft = {
  method: PaymentMethod;
  amount: string;
  installments: string;
  first_due_date: string;
};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const supabase: SupabaseClient | null =
  supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
const pages: Page[] = ["Visão geral", "Clientes", "Fornecedores", "Estoque", "Serviços", "Compras", "Financeiro", "PDV", "NF-e", "Equipe", "Configurações"];
const paymentMethods: Array<{ value: PaymentMethod; label: string }> = [
  { value: "cash", label: "Dinheiro" },
  { value: "pix", label: "Pix" },
  { value: "debit_card", label: "Cartão de débito" },
  { value: "credit_card", label: "Cartão de crédito" },
  { value: "boleto", label: "Boleto (registrar para receber)" },
  { value: "store_credit", label: "Fiado (contas a receber)" },
];

function emptyCustomerDraft(): CustomerDraft {
  return {
    customer_type: "individual",
    name: "",
    trade_name: "",
    tax_id: "",
    state_registration: "",
    municipal_registration: "",
    icms_registration_status: "",
    phone: "",
    email: "",
    postal_code: "",
    street: "",
    number: "",
    complement: "",
    neighborhood: "",
    city: "",
    state: "",
    ibge_code: "",
  };
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function localDateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    home: "M3 10.5 12 3l9 7.5M5 9v11h14V9M9 20v-6h6v6",
    people: "M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m6-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm6-7.9a4 4 0 0 1 0 7.8M20 21v-2a4 4 0 0 0-3-3.87",
    box: "m12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8m-9 5v9",
    service: "M9 6.75h6m-6 4.5h6m-6 4.5h3m8.25-9.75A2.25 2.25 0 0 0 18 3.75H6A2.25 2.25 0 0 0 3.75 6v12A2.25 2.25 0 0 0 6 20.25h12A2.25 2.25 0 0 0 20.25 18V6Z",
    team: "M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m6-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm7-5h6m-3-3v6",
    cart: "M3 3h2l2.4 12.2a2 2 0 0 0 2 1.6h8.8a2 2 0 0 0 2-1.6L22 7H6m4 13a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm8 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
    receipt: "M4 3h16v18l-3-2-3 2-3-2-3 2-4-2V3Zm4 5h8m-8 4h8m-8 4h5",
    settings: "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-1.6 2.77-.08-.02a1.7 1.7 0 0 0-1.79.65l-.05.07h-3.2l-.03-.08a1.7 1.7 0 0 0-1.58-1.04 1.7 1.7 0 0 0-1.58 1.04l-.03.08h-3.2l-.05-.07a1.7 1.7 0 0 0-1.79-.65l-.08.02-1.6-2.77.06-.06A1.7 1.7 0 0 0 4.6 15l-.08-.03v-3.2l.08-.03a1.7 1.7 0 0 0 .65-1.79l-.02-.08L6.83 7.1l.08.02a1.7 1.7 0 0 0 1.79-.65l.05-.07h3.2l.03.08a1.7 1.7 0 0 0 3.16 0l.03-.08h3.2l.05.07a1.7 1.7 0 0 0 1.79.65l.08-.02 1.6 2.77-.06.06a1.7 1.7 0 0 0-.34 1.87l.08.03v3.2l-.08.03Z",
    search: "m20 20-4.3-4.3M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z",
    plus: "M12 5v14m-7-7h14",
    close: "m18 6-12 12M6 6l12 12",
    logout: "M10 17l5-5-5-5m5 5H3m9-9h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6",
    arrow: "M5 12h14m-7-7 7 7-7 7",
  };
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name] ?? paths.home} />
    </svg>
  );
}

function App() {
  if (new URLSearchParams(window.location.search).has("catalogo")) {
    return supabase ? <Storefront supabase={supabase} /> : <p>Catálogo indisponível.</p>;
  }
  return <ManagementApp />;
}

function ManagementApp() {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(!supabase);
  const [page, setPage] = useState<Page>("Visão geral");
  const [financeDirection,setFinanceDirection]=useState<"payable"|"receivable">("payable");
  const overview = page === "Visão geral";
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [team, setTeam] = useState<Profile[]>([]);
  const [dashboardRevision, setDashboardRevision] = useState(0);
  const [sales, setSales] = useState<Sale[]>([]);
  const [receivables, setReceivables] = useState<Receivable[]>([]);
  const [receivablesAvailable, setReceivablesAvailable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [customerTab, setCustomerTab] = useState<"all" | CustomerKind>("all");
  const [customerSearchField, setCustomerSearchField] = useState<CustomerSearchField>("all");
  const [modal, setModal] = useState<"customer" | "product" | "service" | null>(null);
  const [saving, setSaving] = useState(false);
  const [productImage, setProductImage] = useState<File | null>(null);
  const galleryFiles = useRef<File[]>([]);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [imageProduct, setImageProduct] = useState<Product | null>(null);
  const [imageNotice, setImageNotice] = useState<{ message: string; warning: boolean } | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});
  const [productSearch, setProductSearch] = useState("");
  const productSearchRef = useRef<HTMLInputElement>(null);
  const purchaseProductCreated = useRef<((product: PurchaseProduct & { sale_price: number }) => void) | null>(null);
  const [saleCustomerId, setSaleCustomerId] = useState("");
  const [saleDocumentKind, setSaleDocumentKind] = useState<CustomerKind>("individual");
  const [saleDocument, setSaleDocument] = useState("");
  const [customerToUpdate, setCustomerToUpdate] = useState<CustomerReference | null>(null);
  const [customerDetails, setCustomerDetails] = useState<Customer | null>(null);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [customerToDelete, setCustomerToDelete] = useState<Customer | null>(null);
  const [customerInactive, setCustomerInactive] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deletingCustomer, setDeletingCustomer] = useState(false);
  const [payments, setPayments] = useState<PaymentDraft[]>([
    { method: "cash", amount: "", installments: "1", first_due_date: "" },
  ]);
  const [saleSaving, setSaleSaving] = useState(false);
  const documentDialog = useRef<HTMLDialogElement>(null);
  const checkoutBusy = useRef(false);
  const [saleError, setSaleError] = useState("");
  const [saleNotice, setSaleNotice] = useState("");
  const [checkoutRequestId, setCheckoutRequestId] = useState<string | null>(null);
  const [customerDraft, setCustomerDraft] = useState<CustomerDraft>(emptyCustomerDraft);
  const [cnpjLookup, setCnpjLookup] = useState<CnpjLookup>({ status: "idle", message: "" });
  const [postalLookup, setPostalLookup] = useState<CnpjLookup>({ status: "idle", message: "" });
  const [postalRequest, setPostalRequest] = useState<{ cep: string } | null>(null);
  const postalFieldsEdited = useRef(new Set<keyof PostalAddress>());
  const manualCustomerFields = useRef(new Set<CustomerDraftField>());
  const autoFilledCustomerFields = useRef(new Set<CustomerDraftField>());
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const productImages = useProductImageUrls(supabase, products, page === "Estoque" && Boolean(session));

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) setError(`Não foi possível verificar a sessão: ${sessionError.message}`);
      setSession(data.session);
      setSessionReady(true);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      setSession(currentSession);
      setError("");
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const loadData = useCallback(async (throwOnFailure = false) => {
    if (!supabase || !session || session.user.role === pendingPasswordRole) return;
    setLoading(true);
    setError("");
    setReceivablesAvailable(null);
    try {
      if (overview) {
        const profile = await supabase.from("profiles").select("id,full_name,role,created_at").eq("id",session.user.id).single();
        if (profile.error) throw profile.error;
        if (["technician","finance"].includes(profile.data.role)) {
          setTeam([profile.data]);
          setCustomers([]); setProducts([]); setServices([]); setSales([]); setReceivables([]);
          return;
        }
      }
      const [customerResult, productResult, serviceResult, teamResult, salesResult, receivablesResult] = await Promise.all([
        supabase.from("customers").select("id,name,phone,email,customer_type,tax_id,trade_name,state_registration,municipal_registration,icms_registration_status,postal_code,street,number,complement,neighborhood,city,state,ibge_code,is_active,created_at").order("created_at", { ascending: false }),
        supabase.from("products").select("*").order("name"),
        supabase.from("services").select("id,name,price").order("name"),
        supabase.from("profiles").select("id,full_name,role,created_at").order("created_at"),
        supabase.from("sales").select("id,sale_number,sale_type,customer_name,total_amount,payment_status,nfce_status,created_at").order("created_at", { ascending: false }).limit(30),
        supabase.from("accounts_receivable").select("id,sale_number,customer_name,installment_number,amount,due_date").eq("status", "pending").order("due_date").limit(100),
      ]);
      const issue = customerResult.error ?? productResult.error ?? serviceResult.error ?? teamResult.error ?? salesResult.error ?? receivablesResult.error;
      if (issue) throw new Error(issue.message);
      const originalReceivables = receivablesResult.data ?? [];
      let updatedReceivables: Receivable[];
      if (import.meta.env.VITE_FINANCE_DRAFT === "true" && originalReceivables.length) {
        const balances = await supabase.rpc("finance_receivable_balances", { p_receivable_ids: originalReceivables.map((item) => item.id) });
        if (balances.error) throw new Error(balances.error.message);
        updatedReceivables = mergeReceivableBalances(originalReceivables, balances.data);
      } else {
        updatedReceivables = originalReceivables.map((item) => ({ ...item, financial_amount: Number(item.amount), settled_amount: 0 }));
      }
      setCustomers(customerResult.data ?? []);
      setProducts((productResult.data ?? []).map((p) => ({ ...p, stock: p.stock - (p.return_reserved ?? 0) })));
      setServices(serviceResult.data ?? []);
      setTeam(teamResult.data ?? []);
      setSales(salesResult.data ?? []);
      setReceivables(updatedReceivables);
      setReceivablesAvailable(true);
    } catch (issue) {
      setReceivablesAvailable(false);
      const message = issue instanceof Error ? issue.message : "erro de conexão";
      setError(`Falha ao carregar os dados: ${message}. Confira se a migração do Supabase foi aplicada.`);
      if (throwOnFailure) throw new Error(message);
    } finally {
      setLoading(false);
    }
  }, [session, overview]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (modal !== "customer" || customerDraft.customer_type !== "company") return;
    const cnpj = normalizeTaxId(customerDraft.tax_id, "company");
    if (cnpj.length !== 14) {
      setCnpjLookup({ status: "idle", message: "" });
      return;
    }
    if (!isValidCnpj(cnpj)) {
      setCnpjLookup({ status: "error", message: "Confira o CNPJ: os dígitos verificadores não são válidos." });
      return;
    }
    if (editingCustomer?.customer_type === "company" && normalizeTaxId(editingCustomer.tax_id ?? "", "company") === cnpj) {
      setCnpjLookup({ status: "idle", message: "" });
      return;
    }

    setCnpjLookup({ status: "loading", message: "Consultando os dados públicos do CNPJ…" });
    const controller = new AbortController();
    let timedOut = false;
    const requestTimeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 12000);
    const debounceId = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await lookupCompany(cnpj, controller.signal);
          if (controller.signal.aborted) return;
          const fields = ["name", "trade_name", "phone", "email", "postal_code", "street", "number", "complement", "neighborhood", "city", "state", "ibge_code"] as const satisfies ReadonlyArray<CustomerDraftField>;
          setCustomerDraft((current) => {
            if (current.customer_type !== "company" || normalizeTaxId(current.tax_id, "company") !== cnpj) return current;
            const updated = { ...current };
            for (const field of fields) {
              const value = field === "postal_code" ? formatPostalCode(result[field]) : result[field];
              if (value && !manualCustomerFields.current.has(field)) {
                updated[field] = value;
                autoFilledCustomerFields.current.add(field);
              }
            }
            return updated;
          });
          if (controller.signal.aborted) return;
          setCnpjLookup({ status: "success", message: "Dados localizados. Revise as informações antes de salvar." });
        } catch (issue) {
          if (controller.signal.aborted && !timedOut) return;
          setCnpjLookup({
            status: "error",
            message: timedOut
              ? "A consulta excedeu o tempo limite. Você pode preencher os dados manualmente."
              : issue instanceof Error
              ? issue.message
              : "Não foi possível consultar o CNPJ. Você pode preencher os dados manualmente.",
          });
        } finally {
          window.clearTimeout(requestTimeoutId);
        }
      })();
    }, 450);

    return () => {
      window.clearTimeout(debounceId);
      window.clearTimeout(requestTimeoutId);
      controller.abort();
    };
  }, [customerDraft.customer_type, customerDraft.tax_id, modal, editingCustomer]);

  useEffect(() => {
    if (modal !== "customer" || !postalRequest) return;
    const { cep } = postalRequest;
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 12000);
    const debounceId = window.setTimeout(() => {
      void (async () => {
        try {
          const address = await lookupPostalCode(cep, controller.signal);
          if (controller.signal.aborted) return;
          setCustomerDraft((current) => {
            if (documentDigits(current.postal_code) !== cep) return current;
            const updated = { ...current };
            for (const field of Object.keys(address) as Array<keyof PostalAddress>) {
              if (!postalFieldsEdited.current.has(field)) updated[field] = address[field];
            }
            return updated;
          });
          setPostalLookup({
            status: "success",
            message: Object.values(address).some((value) => !value)
              ? "CEP localizado, mas alguns dados não foram informados. Complete e revise o endereço."
              : "Endereço localizado. Confira os dados e informe o número e complemento.",
          });
        } catch (issue) {
          if (controller.signal.aborted && !timedOut) return;
          setPostalLookup({
            status: "error",
            message: timedOut
              ? "A consulta de CEP excedeu o tempo limite. Preencha o endereço manualmente."
              : issue instanceof TypeError || issue instanceof SyntaxError
              ? "Não foi possível consultar o CEP. Preencha o endereço manualmente."
              : issue instanceof Error ? issue.message : "Não foi possível consultar o CEP. Preencha o endereço manualmente.",
          });
        } finally {
          window.clearTimeout(timeoutId);
        }
      })();
    }, 450);
    return () => {
      window.clearTimeout(debounceId);
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [modal, postalRequest]);

  const filteredCustomers = useMemo(() => {
    return customers.filter((customer) =>
      (customerTab === "all" || customer.customer_type === customerTab)
        && matchesCustomer(customer, query, customerSearchField),
    );
  }, [customers, query, customerTab, customerSearchField]);
  const filteredProducts = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("pt-BR");
    if (!value) return products;
    return products.filter((product) =>
      [product.name, product.sku, product.category, product.barcode ?? "", product.ncm ?? "", product.cest ?? ""]
        .some((field) => field.toLocaleLowerCase("pt-BR").includes(value)),
    );
  }, [products, query]);
  const filteredServices = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("pt-BR");
    if (!value) return services;
    return services.filter((service) => service.name.toLocaleLowerCase("pt-BR").includes(value));
  }, [services, query]);
  const lowStock = products.filter((product) => product.stock <= product.min_stock);
  const cartTotal = Number(cart.reduce((total, item) => {
    const product = products.find(({ id }) => id === item.product_id);
    return total + (product?.sale_price ?? 0) * item.quantity;
  }, 0).toFixed(2));
  const paymentAmountAt = (index: number) => {
    const payment = payments[index];
    if (payment.amount.trim()) return Number(payment.amount);
    const allocated = payments.slice(0, index).reduce((total, line) => total + (line.amount.trim() ? Number(line.amount) : 0), 0);
    return Math.max(0, Number((cartTotal - allocated).toFixed(2)));
  };
  const totalPaidOrScheduled = Number(payments.reduce((total, _payment, index) => total + paymentAmountAt(index), 0).toFixed(2));

  const productSearchResults = useMemo(() => {
    const value = productSearch.trim().toLocaleLowerCase("pt-BR");
    if (!value) return [];
    return products.filter((product) =>
      product.stock > 0
      && [product.name, product.sku, product.barcode ?? ""]
        .some((field) => field.toLocaleLowerCase("pt-BR").includes(value)),
    ).slice(0, 12);
  }, [products, productSearch]);

  function addProductById(productId: string) {
    const product = products.find(({ id }) => id === productId);
    if (!product) {
      setSaleError("O produto não foi encontrado. Atualize os dados e tente novamente.");
      return;
    }
    if (product.stock < 1) {
      setSaleError(`O produto "${product.name}" está sem estoque.`);
      return;
    }
    const existing = cart.find((item) => item.product_id === product.id);
    if (existing && existing.quantity >= product.stock) {
      setSaleError(`Estoque insuficiente para "${product.name}". Disponível: ${product.stock}.`);
      return;
    }
    setCart((current) => existing
      ? current.map((item) => item.product_id === product.id ? { ...item, quantity: item.quantity + 1 } : item)
      : [...current, { product_id: product.id, quantity: 1 }]);
    setProductSearch("");
    setSaleError("");
    window.requestAnimationFrame(() => productSearchRef.current?.focus());
  }

  function handleProductSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const value = productSearch.trim().toLocaleLowerCase("pt-BR");
    if (!value) return;
    const exactMatches = products.filter((product) =>
      product.stock > 0
      && (product.sku.toLocaleLowerCase("pt-BR") === value
        || (product.barcode ?? "").toLocaleLowerCase("pt-BR") === value),
    );
    if (exactMatches.length === 1) {
      addProductById(exactMatches[0].id);
      return;
    }
    if (exactMatches.length > 1) {
      setSaleError("Este código corresponde a mais de um produto. Selecione o correto na lista.");
      return;
    }
    if (productSearchResults.length === 1) {
      addProductById(productSearchResults[0].id);
      return;
    }
    setSaleError(productSearchResults.length === 0
      ? "Nenhum produto disponível corresponde ao código ou à busca."
      : "Há vários produtos correspondentes. Selecione o correto na lista.");
  }

  function updateCartQuantity(productId: string, quantity: number) {
    setQuantityDrafts((current) => {
      const { [productId]: _draft, ...remaining } = current;
      return remaining;
    });
    const product = products.find(({ id }) => id === productId);
    if (product && quantity > product.stock) {
      setSaleError(`Estoque insuficiente para "${product.name}". Disponível: ${product.stock}.`);
      return;
    }
    if (quantity < 1) {
      setCart((current) => current.filter(({ product_id }) => product_id !== productId));
      setSaleError("");
      return;
    }
    setCart((current) => current.map((item) => item.product_id === productId
      ? { ...item, quantity: Math.floor(quantity) }
      : item));
    setSaleError("");
  }

  function updatePayment(index: number, patch: Partial<PaymentDraft>) {
    setPayments((current) => current.map((payment, paymentIndex) =>
      paymentIndex === index ? { ...payment, ...patch } : payment,
    ));
  }

  function addPaymentLine() {
    if (payments.length >= 10) {
      setSaleError("Cada venda aceita até 10 formas de pagamento.");
      return;
    }
    setPayments((current) => [...current, {
      method: "pix",
      amount: "",
      installments: "1",
      first_due_date: "",
    }]);
    setSaleError("");
  }

  async function handleCheckout(saleType?: Sale["sale_type"]) {
    if (!supabase || saleSaving || checkoutBusy.current || modal) return;
    if (saleType) documentDialog.current?.close();
    setSaleError("");
    setSaleNotice("");
    if (cart.length === 0) {
      setSaleError("Adicione ao menos um produto à venda.");
      return;
    }
    const selectedCustomer = customers.find((customer) => customer.id === saleCustomerId);
    if (selectedCustomer && !selectedCustomer.is_active) {
      setSaleError("Cliente inativo. Reative o cadastro antes de registrar a venda.");
      return;
    }
    if (saleCustomerId && (!selectedCustomer || !hasValidCustomerDocument(selectedCustomer))) {
      setSaleError("Atualize o CPF ou CNPJ do cliente antes de registrar a venda.");
      if (selectedCustomer) setCustomerToUpdate(selectedCustomer);
      return;
    }
    if (payments.some((_payment, index) => !Number.isFinite(paymentAmountAt(index)) || paymentAmountAt(index) <= 0)) {
      setSaleError("Informe um valor válido e maior que zero para cada forma de pagamento.");
      return;
    }
    if (Math.abs(totalPaidOrScheduled - cartTotal) >= 0.01) {
      setSaleError(`Os pagamentos totalizam ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(totalPaidOrScheduled)}; a venda totaliza ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cartTotal)}.`);
      return;
    }
    const deferredPayments = payments.filter(({ method }) => method === "boleto" || method === "store_credit");
    if (deferredPayments.length > 0 && !saleCustomerId) {
      setSaleError("Selecione um cliente para boleto ou venda fiada.");
      return;
    }
    if (deferredPayments.some(({ first_due_date }) => !first_due_date)) {
      setSaleError("Informe o primeiro vencimento de cada pagamento a prazo.");
      return;
    }

    if (!saleType) {
      if (!documentDialog.current?.open) documentDialog.current?.showModal();
      return;
    }
    checkoutBusy.current = true;
    const requestId = checkoutRequestId ?? window.crypto.randomUUID();
    setCheckoutRequestId(requestId);
    setSaleSaving(true);
    try {
      const { data, error: checkoutError } = await supabase.rpc("create_sale", {
        p_request_id: requestId,
        p_sale_type: saleType,
        p_customer_id: saleCustomerId || null,
        p_items: cart.map(({ product_id, quantity }) => ({ product_id, quantity })),
        p_payments: payments.map((payment, index) => ({
          method: payment.method,
          amount: paymentAmountAt(index),
          installments: payment.method === "boleto" || payment.method === "store_credit"
            ? Number(payment.installments)
            : 1,
          first_due_date: payment.method === "boleto" || payment.method === "store_credit"
            ? payment.first_due_date
            : null,
        })),
      });
      if (checkoutError) {
        setSaleError(`Não foi possível registrar a venda: ${checkoutError.message}`);
        return;
      }

      const result = isRecord(data) ? data : {};
      const saleId = result.sale_id;
      setSaleNotice("Venda registrada e estoque atualizado.");
      setCart([]);
      setQuantityDrafts({});
      setSaleCustomerId("");
      setPayments([{ method: "cash", amount: "", installments: "1", first_due_date: "" }]);
      setCheckoutRequestId(null);
      await loadData();
      try {
        if (typeof saleId !== "string") throw new Error();
        const saved = await supabase.from("sales")
          .select("id,sale_number,sale_type,customer_name,total_amount,payment_status,nfce_status,created_at")
          .eq("id", saleId).single();
        if (!saved.data || saved.error) throw new Error();
        const sale: Sale = saved.data;
        const message = `Venda #${sale.sale_number} registrada e estoque atualizado.`;
        if (sale.sale_type === "pdv") {
          setSaleNotice(message + " Cupom avulso sem valor fiscal.");
          await printSale(sale);
        } else {
          setSaleNotice(message + " NFC-e pendente de integração. Nenhuma nota foi emitida.");
        }
      } catch {
        setSaleError("Venda registrada. Confira o documento no histórico do PDV. Não refaça a venda.");
      }
    } catch (issue) {
      setSaleError(`Não foi possível concluir a venda: ${issue instanceof Error ? issue.message : "falha inesperada"}. Tente novamente; a solicitação usa um identificador seguro contra duplicidade.`);
    } finally {
      checkoutBusy.current = false;
      setSaleSaving(false);
    }
  }

  async function handleReceiveInstallment(receivableId: string) {
    if (!supabase) return;
    setSaleError("");
    const { error: receiveError } = await supabase.rpc("mark_receivable_paid", {
      p_receivable_id: receivableId,
    });
    if (receiveError) {
      setSaleError(`Não foi possível registrar o recebimento: ${receiveError.message}`);
      return;
    }
    await loadData();
  }

  const checkoutHandlerRef = useRef(handleCheckout);
  checkoutHandlerRef.current = handleCheckout;

  useEffect(() => {
    if (page !== "PDV") return;
    const focusFrame = window.requestAnimationFrame(() => productSearchRef.current?.focus());
    const handleTerminalShortcut = (event: KeyboardEvent) => {
      if (documentDialog.current?.open || event.repeat) return;
      if (event.key === "F2") {
        event.preventDefault();
        productSearchRef.current?.focus();
      } else if (event.key === "F9") {
        event.preventDefault();
        void checkoutHandlerRef.current();
      }
    };
    window.addEventListener("keydown", handleTerminalShortcut);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener("keydown", handleTerminalShortcut);
    };
  }, [page]);

  function openModal(type: "customer" | "product" | "service") {
    if (type === "product") { setProductImage(null); setEditingProduct(null); }
    if (type === "customer") {
      setEditingCustomer(null);
      setCustomerInactive(false);
      setCustomerDraft({ ...emptyCustomerDraft(), customer_type: page === "Clientes" && customerTab !== "all" ? customerTab : "individual" });
      setCnpjLookup({ status: "idle", message: "" });
      setPostalLookup({ status: "idle", message: "" });
      setPostalRequest(null);
      postalFieldsEdited.current.clear();
      manualCustomerFields.current.clear();
      autoFilledCustomerFields.current.clear();
    }
    setModal(type);
  }

  function editCustomer(customer: Customer) {
    const draft: CustomerDraft = {
      customer_type: customer.customer_type,
      name: customer.name,
      phone: customer.phone,
      tax_id: customer.tax_id ?? "",
      trade_name: customer.trade_name ?? "",
      state_registration: customer.state_registration ?? "",
      municipal_registration: customer.municipal_registration ?? "",
      icms_registration_status: customer.icms_registration_status ?? "",
      email: customer.email ?? "",
      postal_code: customer.postal_code ?? "",
      street: customer.street ?? "",
      number: customer.number ?? "",
      complement: customer.complement ?? "",
      neighborhood: customer.neighborhood ?? "",
      city: customer.city ?? "",
      state: customer.state ?? "",
      ibge_code: customer.ibge_code ?? "",
    };
    manualCustomerFields.current = new Set((Object.keys(draft) as Array<keyof CustomerDraft>)
      .filter((field): field is CustomerDraftField => field !== "customer_type" && Boolean(draft[field])));
    autoFilledCustomerFields.current.clear();
    setCnpjLookup({ status: "idle", message: "" });
    setPostalLookup({ status: "idle", message: "" });
    setPostalRequest(null);
    postalFieldsEdited.current.clear();
    setCustomerDraft(draft);
    setCustomerInactive(!customer.is_active);
    setEditingCustomer(customer);
    setCustomerDetails(null);
    setError("");
    setModal("customer");
  }

  async function deleteCustomer() {
    if (!supabase || !customerToDelete || deletingCustomer) return;
    setDeletingCustomer(true);
    setDeleteError("");
    const { data, error: deleteIssue } = await supabase.from("customers").delete()
      .eq("id", customerToDelete.id).select("id").maybeSingle();
    if (deleteIssue) {
      setDeleteError(deleteIssue.code === "23503"
        ? "Este cliente possui vendas, ordens de serviço, rascunhos de NF-e ou contas vinculadas e não pode ser excluído. Você pode inativá-lo."
        : `Não foi possível excluir o cliente: ${deleteIssue.message}`);
    } else if (!data) {
      setDeleteError("O cliente não foi excluído. Atualize a lista e confira suas permissões.");
    } else {
      if (saleCustomerId === customerToDelete.id) setSaleCustomerId("");
      setCustomerToDelete(null);
      await loadData();
    }
    setDeletingCustomer(false);
  }

  function updateCustomerField(field: CustomerDraftField, value: string) {
    manualCustomerFields.current.add(field);
    const postalFields: Array<keyof PostalAddress> = ["street", "neighborhood", "city", "state", "ibge_code"];
    if (field === "street" || field === "neighborhood" || field === "city" || field === "state" || field === "ibge_code") {
      postalFieldsEdited.current.add(field);
    }
    if (field === "postal_code") {
      const cep = documentDigits(value).slice(0, 8);
      postalFieldsEdited.current.clear();
      for (const postalField of postalFields) manualCustomerFields.current.add(postalField);
      setPostalRequest(cep.length === 8 ? { cep } : null);
      setPostalLookup(cep.length === 8
        ? { status: "loading", message: "Consultando CEP no ViaCEP…" }
        : { status: "idle", message: cep ? "Digite os oito dígitos do CEP e confira o endereço." : "" });
    }
    setCustomerDraft((current) => {
      const nextValue = field === "tax_id"
        ? formatTaxId(value, current.customer_type)
        : field === "postal_code"
          ? formatPostalCode(value)
          : value;
      const updated = { ...current, [field]: nextValue };
      if (field === "tax_id" && normalizeTaxId(current.tax_id, current.customer_type) !== normalizeTaxId(nextValue, current.customer_type)) {
        for (const autoFilledField of autoFilledCustomerFields.current) {
          if (!manualCustomerFields.current.has(autoFilledField)) updated[autoFilledField] = "";
        }
        autoFilledCustomerFields.current.clear();
      }
      return updated;
    });
  }

  function updateCustomerType(customerType: CustomerKind) {
    const autoFilledFields = [...autoFilledCustomerFields.current];
    setCustomerDraft((current) => {
      const updated = {
        ...current,
        customer_type: customerType,
        tax_id: "",
        trade_name: customerType === "individual" ? "" : current.trade_name,
        state_registration: customerType === "individual" ? "" : current.state_registration,
        municipal_registration: customerType === "individual" ? "" : current.municipal_registration,
        icms_registration_status: customerType === "individual" ? "" : current.icms_registration_status,
      };
      if (customerType === "individual") {
        for (const autoFilledField of autoFilledFields) {
          if (!manualCustomerFields.current.has(autoFilledField)) updated[autoFilledField] = "";
        }
        for (const field of ["trade_name", "state_registration", "municipal_registration", "icms_registration_status"] as const) {
          manualCustomerFields.current.delete(field);
        }
      }
      return updated;
    });
    manualCustomerFields.current.delete("tax_id");
    autoFilledCustomerFields.current.clear();
    setCnpjLookup({ status: "idle", message: "" });
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    setLoginLoading(true);
    setLoginError("");
    const { error: authError } = await supabase.auth.signInWithPassword({ email: loginEmail, password: loginPassword });
    if (authError) setLoginError(authError.message === "Invalid login credentials" ? "E-mail ou senha incorretos." : authError.message);
    setLoginLoading(false);
  }

  async function handleSignOut() {
    if (!supabase) return;
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError(`Não foi possível sair: ${signOutError.message}`);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !modal || saving) return;
    const values = new FormData(event.currentTarget);
    const variants = readVariants(values);
    const customerType = values.get("customer_type") === "company" ? "company" : "individual";
    const taxId = normalizeTaxId(String(values.get("tax_id") ?? ""), customerType);
    if (modal === "customer" && customerType === "company" && !isValidCnpj(taxId)) {
      setError("Informe um CNPJ válido para cadastrar a pessoa jurídica.");
      return;
    }
    if (modal === "customer" && customerType === "individual" && !isValidCpf(taxId)) {
      setError("Informe um CPF válido para cadastrar a pessoa física.");
      return;
    }

    setError("");
    const optionalValue = (field: string) => String(values.get(field) ?? "").trim() || null;
    const productFiscalCodes = [
      ["NCM", optionalValue("ncm"), /^\d{8}$/],
      ["CEST", optionalValue("cest"), /^\d{7}$/],
      ["CST do ICMS", optionalValue("icms_cst"), /^\d{2}$/],
      ["CSOSN", optionalValue("icms_csosn"), /^\d{3}$/],
      ["CST do IPI", optionalValue("ipi_cst"), /^\d{2}$/],
      ["CST do PIS", optionalValue("pis_cst"), /^\d{2}$/],
      ["CST do COFINS", optionalValue("cofins_cst"), /^\d{2}$/],
      ["CST do IBS/CBS", optionalValue("ibs_cbs_cst"), /^\d{3}$/],
      ["cClassTrib", optionalValue("cclasstrib"), /^\d{6}$/],
    ] as const;
    if (modal === "product") {
      const pricingError = priceIssue(variants,Number(values.get("catalog_installments")));
      if (pricingError) { setError(pricingError); return; }
      if (!variants.length && values.has("catalog_visible") && (Number(values.get("sale_price")) < Number(values.get("catalog_installments")) / 100 ||
          Number(values.get("catalog_pix")) > Number(values.get("sale_price")))) {
        setError("Confira o preço de venda. Cada parcela deve ter pelo menos R$ 0,01 e o Pix não pode superar o valor no cartão.");
        return;
      }
      if (editingProduct && !["admin", "manager"].includes(team.find((member) => member.id === session?.user.id)?.role ?? "")) {
        setError("Somente gerentes e administradores podem editar produtos.");
        return;
      }
      if (productImage) {
        const imageError = validateProductImage(productImage);
        if (imageError) {
          setError(imageError);
          return;
        }
      }
      const invalidCode = productFiscalCodes.find(([, code, pattern]) => code !== null && !pattern.test(code));
      if (invalidCode) {
        setError(`${invalidCode[0]} deve conter somente números e ter o tamanho indicado.`);
        return;
      }
    }
    setSaving(true);
    const customerValues = {
          name: String(values.get("name") ?? "").trim(),
          phone: String(values.get("phone") ?? "").trim(),
          email: optionalValue("email"),
          customer_type: customerType,
          tax_id: taxId || null,
          trade_name: optionalValue("trade_name"),
          state_registration: optionalValue("state_registration"),
          municipal_registration: optionalValue("municipal_registration"),
          icms_registration_status: optionalValue("icms_registration_status"),
          postal_code: documentDigits(String(values.get("postal_code") ?? "")).slice(0, 8) || null,
          street: optionalValue("street"),
          number: optionalValue("number"),
          complement: optionalValue("complement"),
          neighborhood: optionalValue("neighborhood"),
          city: optionalValue("city"),
          state: optionalValue("state")?.toUpperCase() ?? null,
          ibge_code: optionalValue("ibge_code"),
          is_active: !customerInactive,
        };
    const productValues = {
          name: String(values.get("name") ?? "").trim(),
          sku: String(values.get("sku") ?? "").trim(),
          category: String(values.get("category") ?? "").trim(),
          min_stock: Number(values.get("min_stock")),
          sale_price: Number(values.get("sale_price")),
          ...(canEditProduct && {
            catalog_visible: values.has("catalog_visible"),
            catalog_variants: variants,
            catalog_colors: values.getAll("catalog_colors").map(String),
            catalog_sizes: values.getAll("catalog_sizes").map(Number),
            catalog_pix: optionalValue("catalog_pix") ? Number(values.get("catalog_pix")) : null,
            catalog_installments: Number(values.get("catalog_installments") || 1),
          }),
          cost_price: Number(values.get("cost_price")),
          barcode: optionalValue("barcode"),
          brand: optionalValue("brand"),
          model: optionalValue("model"),
          unit: String(values.get("unit") ?? "UN").trim().toUpperCase(),
          tax_unit: String(values.get("tax_unit") ?? "UN").trim().toUpperCase(),
          tax_conversion_factor: Number(values.get("tax_conversion_factor")),
          ncm: optionalValue("ncm"),
          cest: optionalValue("cest"),
          icms_origin: optionalValue("icms_origin") === null ? null : Number(values.get("icms_origin")),
          icms_cst: optionalValue("icms_cst"),
          icms_csosn: optionalValue("icms_csosn"),
          ipi_cst: optionalValue("ipi_cst"),
          pis_cst: optionalValue("pis_cst"),
          cofins_cst: optionalValue("cofins_cst"),
          ibs_cbs_cst: optionalValue("ibs_cbs_cst"),
          cclasstrib: optionalValue("cclasstrib"),
        };
    const result = modal === "customer"
      ? editingCustomer
        ? await supabase.from("customers").update(customerValues).eq("id", editingCustomer.id).select("id").single()
        : await supabase.from("customers").insert(customerValues).select("id").single()
      : modal === "product"
      ? editingProduct
        ? await supabase.from("products").update(productValues).eq("id", editingProduct.id).eq("version", editingProduct.version).select("id").maybeSingle()
        : await supabase.from("products").insert({ ...productValues, stock: (page === "Compras" || page === "Ordens de Serviço") ? 0 : Number(values.get("stock")) }).select("id").single()
      : await supabase.from("services").insert({
          name: String(values.get("name") ?? "").trim(),
          price: Number(values.get("price")),
        });
    if (result.error) {
      setError(result.error.code === "23505" && modal === "customer" ? "CPF ou CNPJ já cadastrado. Consulte o documento para selecionar o cliente existente." : `Não foi possível salvar: ${result.error.message}`);
    } else if (modal === "product" && editingProduct && !result.data) {
      setError("O produto foi alterado ou removido, ou sua permissão mudou. Feche e atualize a lista antes de tentar novamente.");
    } else {
      let imageMessage = "";
      if (modal === "product" && canEditProduct && result.data && "id" in result.data && typeof result.data.id === "string") {
        const previous = editingProduct?.catalog_images ?? [];
        const keep = values.getAll("catalog_images").map(String);
        if (galleryFiles.current.length || keep.length !== previous.length) {
          try {
            await saveGallery(supabase,result.data.id,previous,keep,galleryFiles.current);
          } catch (issue) {
            imageMessage = "Produto salvo. " + (issue instanceof Error ? issue.message : "Confira a galeria do produto.");
          }
        }
      }
      if (modal === "product" && productImage) {
        if (!result.data || typeof result.data !== "object" || !("id" in result.data) || typeof result.data.id !== "string") {
          imageMessage = "O produto foi cadastrado, mas não foi possível identificar seu cadastro para enviar a imagem.";
        } else {
          try {
            const warning = await saveProductImage(supabase, { id: result.data.id, image_path: null }, productImage);
            if (warning) imageMessage = warning;
          } catch (issue) {
            imageMessage = `O produto foi cadastrado, mas a imagem não foi confirmada: ${issue instanceof Error ? issue.message : "Erro de conexão."} Confira a imagem no estoque antes de tentar novamente.`;
          }
        }
      }
      if (modal === "customer" && !editingCustomer && !customerInactive && page === "PDV" && typeof result.data === "object" && result.data !== null && "id" in result.data && typeof result.data.id === "string") {
        setSaleCustomerId(result.data.id);
      }
      if (modal === "customer" && editingCustomer?.id === saleCustomerId && customerInactive) setSaleCustomerId("");
      if (modal === "product" && (page === "Compras" || page === "Ordens de Serviço") && !editingProduct && result.data && "id" in result.data && typeof result.data.id === "string") {
        purchaseProductCreated.current?.({ ...productValues, stock: 0, id: result.data.id });
        purchaseProductCreated.current = null;
      }
      setModal(null);
      setProductImage(null);
      await loadData();
      if (imageMessage) {
        setError(imageMessage);
        setImageNotice({warning:true,message:imageMessage});
      }
    }
    setSaving(false);
  }

  if (!sessionReady) return <div className="loading-screen">Verificando seu acesso…</div>;

  const publicTrackingToken = new URLSearchParams(window.location.search).get("os");
  if (publicTrackingToken) {
    return supabase
      ? <PublicWorkOrderTracking supabase={supabase} token={publicTrackingToken} />
      : <div className="loading-screen">O acompanhamento está indisponível neste ambiente.</div>;
  }

  if (!supabase) {
    return (
      <main className="setup-screen">
        <div className="setup-card">
          <img className="brand-mark" src="/placetech-symbol.jpeg" alt="Placetech" />
          <span className="eyebrow">PLACETECH GESTÃO</span>
          <h1>Seu próximo passo começa aqui.</h1>
          <p>Adicione as credenciais públicas do seu projeto Supabase para habilitar o acesso ao sistema.</p>
          <ol>
            <li>Copie <code>.env.example</code> para <code>.env.local</code>.</li>
            <li>Preencha a URL e a chave publicável (anon) do projeto.</li>
            <li>Execute <code>npm run dev</code> para abrir o sistema.</li>
          </ol>
          <p className="setup-note">Nunca use a chave <code>service_role</code> no navegador.</p>
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="login-screen">
        <section className="login-aside">
          <img className="brand-lockup" src="/placetech.png" alt="Placetech Gestão" />
          <div className="login-message">
            <span className="eyebrow">GESTÃO PARA QUEM FAZ ACONTECER</span>
            <h1>Sua operação,<br />mais organizada.</h1>
            <p>Clientes, estoque e equipe em um só lugar. Feito para a rotina da sua assistência.</p>
          </div>
          <span className="login-footer">Placetech Gestão · Assistência técnica & loja</span>
        </section>
        <section className="login-form-wrap">
          <form className="login-form" onSubmit={handleLogin}>
            <span className="eyebrow">BEM-VINDO DE VOLTA</span>
            <h2>Entrar na sua conta</h2>
            <p>Acesse com o e-mail e a senha cadastrados no Supabase.</p>
            {loginError && <div className="alert error">{loginError}</div>}
            <label>E-mail<input type="email" autoComplete="email" value={loginEmail} onChange={(event) => setLoginEmail(event.target.value)} required placeholder="voce@empresa.com" /></label>
            <label>Senha<input type="password" autoComplete="current-password" value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)} required placeholder="Sua senha" /></label>
            <button className="button primary wide" disabled={loginLoading}>{loginLoading ? "Entrando…" : "Entrar"} <Icon name="arrow" /></button>
            <span className="login-help">Ainda não tem usuário? Solicite acesso a um administrador ou gerente.</span>
          </form>
        </section>
      </main>
    );
  }

  if (session.user.role === pendingPasswordRole) return <PasswordSetup supabase={supabase} />;

  const financeRole = team.find((member) => member.id === session.user.id)?.role ?? "staff";
  const canEditProduct = ["admin", "manager"].includes(financeRole);
  const financeEnabled = import.meta.env.VITE_FINANCE_DRAFT === "true" && ["admin", "manager", "finance"].includes(financeRole);
  const pageIcon: Record<Page, string> = { "Visão geral": "home", Clientes: "people", Fornecedores: "people", "Ordens de Serviço": "service", Serviços: "service", Estoque: "box", Compras: "cart", Financeiro: "receipt", Equipe: "team", PDV: "cart", "NF-e": "receipt", Configurações: "settings" };
  const pageDescription: Record<Page, string> = {
    "Visão geral": financeRole === "technician" ? "Acompanhe suas ordens e os serviços que aguardam um técnico." :
      financeRole === "finance" ? "Confira saldos e vencimentos." : "Acompanhe os números e a rotina da sua loja.",
    Clientes: "Organize os contatos e o histórico de quem confia no seu trabalho.",
    Fornecedores: "Cadastre e gerencie os fornecedores das suas compras.",
    "Ordens de Serviço": "Organize o balcão, a bancada técnica, os prazos e as retiradas.",
    Serviços: "Cadastre os serviços oferecidos e seus valores.",
    Estoque: "Tenha seus produtos e peças sempre sob controle.",
    Compras: "Revise notas de compra e registre entradas no estoque.",
    Financeiro: "Acompanhe contas, baixas e compromissos financeiros.",
    Equipe: "Veja quem faz parte da sua operação.",
    PDV: "Registre vendas, escolha o documento e acompanhe os recebimentos.",
    "NF-e": "Prepare rascunhos de vendas e devoluções, sem emissão fiscal.",
    Configurações: "Centralize as futuras configurações dos módulos da loja.",
  };

  async function printSale(sale: Sale) {
    if (!supabase) return;
    setSaleError("");
    try {
      const { data, error } = await supabase.from("sale_items").select("id,product_name,quantity,unit_price,line_total")
        .eq("sale_id", sale.id).order("created_at").order("id");
      if (error || !data?.length) throw new Error("Não foi possível consultar os itens da venda.");
      await printReceipt(supabase, <>
        <section className="center"><h1>{sale.sale_type === "pdv" ? "Cupom avulso" : "Comprovante de venda"}</h1><h2>Nº {sale.sale_number}</h2>
          <strong>SEM VALOR FISCAL</strong>
          {sale.sale_type === "nfce" && <p>NFC-e • {nfceStatusName(sale.nfce_status)}</p>}
        </section>
        <section><p>{receiptDate(sale.created_at)}</p><strong>{sale.customer_name || "Consumidor"}</strong></section>
        <section><h3>Produtos</h3>{data.map((item) => <div className="line" key={item.id}>
          <p>{item.product_name}</p><div className="amount"><span>{item.quantity} × {formatCurrency(item.unit_price)}</span>
            <strong>{formatCurrency(item.line_total)}</strong></div></div>)}</section>
        <section><div className="amount"><strong>Total</strong><strong>{formatCurrency(sale.total_amount)}</strong></div>
          <p>Pagamento • {paymentStatusName(sale.payment_status)}</p></section>
      </>);
    } catch (issue) {
      setSaleError(issue instanceof Error ? issue.message : "Não foi possível imprimir a venda.");
    }
  }

  const salesCheckout = () => (
    <>
      <dialog className="checkout-document" ref={documentDialog} aria-labelledby="document-title" aria-describedby="document-note">
        <h2 id="document-title">Deseja emitir NFC-e?</h2>
        <p>Total da venda <strong>{formatCurrency(cartTotal)}</strong></p>
        <p id="document-note" className="document-note">O provedor fiscal ainda não está configurado. Ao escolher Sim, a venda ficará pendente de emissão. Nenhuma NFC-e será transmitida à SEFAZ.</p>
        <p>As duas opções concluem a venda e baixam o estoque.</p>
        <button type="button" className="button primary wide" onClick={() => void handleCheckout("nfce")}>Sim, registrar NFC-e pendente</button>
        <button type="button" className="button secondary wide" onClick={() => void handleCheckout("pdv")}>Não, imprimir cupom sem valor fiscal</button>
        <button type="button" className="text-button" autoFocus onClick={() => documentDialog.current?.close()}>Voltar à venda</button>
      </dialog>
      {saleError && <div className="alert error page-alert"><span>{saleError}</span></div>}
      {saleNotice && <div className="alert success sales-notice" role="status">{saleNotice}</div>}
      <div className="sales-workspace">
        <section className="panel checkout-panel">
          <div className="panel-heading"><div><h2>Nova venda PDV</h2><p>Os produtos são cobrados pelo preço cadastrado e o estoque é atualizado ao concluir.</p></div><div className="terminal-hotkeys"><span><kbd>F2</kbd> Buscar</span><span><kbd>F9</kbd> Finalizar</span></div></div>
          <div className="terminal-scanner">
            <label htmlFor="terminal-product-search">Escaneie o código de barras ou busque um produto</label>
            <div className="terminal-search-box">
              <Icon name="search" />
              <input
                ref={productSearchRef}
                id="terminal-product-search"
                type="search"
                autoComplete="off"
                value={productSearch}
                onChange={(event) => { setProductSearch(event.target.value); setSaleError(""); }}
                onKeyDown={handleProductSearchKeyDown}
                placeholder="Leia o código de barras ou digite nome / SKU"
              />
              <kbd>ENTER</kbd>
            </div>
            <span className="field-hint">O scanner funciona como teclado: leia o código e pressione Enter. F2 volta para a busca.</span>
            {productSearch && <div className="terminal-product-results" role="list" aria-label="Produtos encontrados">
              {productSearchResults.map((product) => <button type="button" className="terminal-product" key={product.id} onClick={() => addProductById(product.id)}>
                <span className="terminal-product-info"><strong>{product.name}</strong><small>{product.sku}{product.barcode ? ` · ${product.barcode}` : ""} · estoque {product.stock}</small></span>
                <strong className="terminal-product-price">{formatCurrency(product.sale_price)}</strong>
                <span className="terminal-add-hint">Adicionar</span>
              </button>)}
              {productSearchResults.length === 0 && <p className="terminal-no-results">Nenhum produto disponível encontrado.</p>}
            </div>}
          </div>
          <div className="table-wrap">
            {cart.length === 0 ? <EmptyState title="Venda sem itens" detail="Escaneie um código de barras ou busque pelo nome/SKU para começar." /> : <table className="cart-table">
              <thead><tr><th>PRODUTO</th><th>PREÇO</th><th>QTD.</th><th>TOTAL</th><th></th></tr></thead>
              <tbody>{cart.map((item) => {
                const product = products.find(({ id }) => id === item.product_id);
                if (!product) return null;
                return <tr key={item.product_id}>
                  <td><strong>{product.name}</strong><small className="cell-sub">{product.sku} · estoque {product.stock}</small></td>
                  <td>{formatCurrency(product.sale_price)}</td>
                  <td><div className="terminal-quantity">
                    <button type="button" aria-label={`Diminuir ${product.name}`} onClick={() => updateCartQuantity(item.product_id, item.quantity - 1)}>−</button>
                    <input className="cart-quantity" aria-label={`Quantidade de ${product.name}`} type="number" min="1" max={product.stock} step="1" value={quantityDrafts[item.product_id] ?? item.quantity} onChange={(event) => setQuantityDrafts((current) => ({ ...current, [item.product_id]: event.target.value }))} onBlur={() => {
                      const draft = quantityDrafts[item.product_id];
                      if (draft !== undefined && draft.trim()) updateCartQuantity(item.product_id, Number(draft));
                      else setQuantityDrafts((current) => {
                        const { [item.product_id]: _draft, ...remaining } = current;
                        return remaining;
                      });
                    }} onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }} />
                    <button type="button" aria-label={`Aumentar ${product.name}`} disabled={item.quantity >= product.stock} onClick={() => updateCartQuantity(item.product_id, item.quantity + 1)}>+</button>
                  </div></td>
                  <td>{formatCurrency(product.sale_price * item.quantity)}</td>
                  <td><button type="button" className="text-button" onClick={() => updateCartQuantity(item.product_id, 0)}>Remover</button></td>
                </tr>;
              })}</tbody>
            </table>}
          </div>
          <div className="sales-total"><span>Total da venda</span><strong>{formatCurrency(cartTotal)}</strong></div>
        </section>

        <section className="panel checkout-panel">
          <div className="panel-heading"><div><h2>Pagamento</h2><p>É possível dividir o total entre diferentes formas.</p></div></div>
          <div className="sales-payment-form">
            <div className="sale-customer-control">
              <div className="sale-document-search">
                <label>Documento
                <select aria-label="Tipo de documento para buscar cliente" value={saleDocumentKind} onChange={(event) => { setSaleDocumentKind(event.target.value as CustomerKind); setSaleDocument(""); }}>
                  <option value="individual">CPF</option><option value="company">CNPJ</option>
                </select>
                </label>
                <label>Buscar por {saleDocumentKind === "company" ? "CNPJ" : "CPF"}
                <CustomerDocumentInput supabase={supabase} kind={saleDocumentKind} value={saleDocument} onChange={setSaleDocument}
                  onFound={(customer) => { setSaleCustomerId(customer.id); setSaleError(""); void loadData(); }} />
                </label>
              </div>
              <label><span>Cliente <span className="optional">(obrigatório para boleto e fiado)</span></span>
                <select value={saleCustomerId} onChange={(event) => {
                  const customer = customers.find((item) => item.id === event.target.value);
                  setSaleCustomerId(event.target.value);
                  if (customer && !hasValidCustomerDocument(customer)) setCustomerToUpdate(customer);
                }}>
                  <option value="">Venda sem cliente identificado</option>
                  {customers.filter((customer) => customer.is_active).map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
                </select>
              </label>
              <button type="button" className="button secondary sale-add-customer" onClick={() => openModal("customer")}><Icon name="plus" /> Cadastrar cliente</button>
            </div>
            <div className="payment-lines">
              {payments.map((payment, index) => {
                const deferred = payment.method === "boleto" || payment.method === "store_credit";
                return <div className="payment-line" key={index}>
                  <div className="payment-line-heading"><strong>Forma {index + 1}</strong>{payments.length > 1 && <button type="button" className="text-button" onClick={() => setPayments((current) => current.filter((_, paymentIndex) => paymentIndex !== index))}>Remover</button>}</div>
                  <label>Forma de pagamento
                    <select value={payment.method} onChange={(event) => updatePayment(index, {
                      method: event.target.value as PaymentMethod,
                      installments: "1",
                      first_due_date: "",
                    })}>
                      {paymentMethods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  <label>Valor (R$)
                    <input type="number" min="0.01" step="0.01" value={payment.amount || paymentAmountAt(index).toFixed(2)} onChange={(event) => updatePayment(index, { amount: event.target.value })} />
                  </label>
                  {deferred && <>
                    <label>Quantidade de parcelas
                      <input type="number" min="1" max="36" step="1" value={payment.installments} onChange={(event) => updatePayment(index, { installments: event.target.value })} />
                    </label>
                    <label>Vencimento da primeira parcela
                      <input type="date" min={localDateInputValue(new Date())} value={payment.first_due_date} onChange={(event) => updatePayment(index, { first_due_date: event.target.value })} />
                    </label>
                    <p className="field-hint">{payment.method === "store_credit"
                      ? "As parcelas serão lançadas no contas a receber, mensalmente a partir do vencimento informado."
                      : "A venda será lançada no contas a receber. O boleto bancário ainda não será gerado até integrar um provedor."}</p>
                  </>}
                </div>;
              })}
            </div>
            <button type="button" className="button secondary" onClick={addPaymentLine}><Icon name="plus" />Adicionar forma de pagamento</button>
            <div className={`payment-balance ${Math.abs(totalPaidOrScheduled - cartTotal) < 0.01 ? "balanced" : "unbalanced"}`}>
              <span>Distribuído</span><strong>{formatCurrency(totalPaidOrScheduled)}</strong><span>Restante</span><strong>{formatCurrency(Math.max(0, cartTotal - totalPaidOrScheduled))}</strong>
            </div>
            <button type="button" className="button primary wide" disabled={saleSaving || cart.length === 0} onClick={() => void handleCheckout()}>
              {saleSaving ? "Registrando venda…" : "Finalizar venda · F9"}
            </button>
          </div>
        </section>
      </div>

      <div className="pdv-history">
        <section className="panel data-panel">
          <div className="panel-heading"><div><h2>Vendas recentes</h2><p>A reimpressão gera um comprovante sem valor fiscal.</p></div></div>
          {sales.length === 0
            ? <EmptyState title="Nenhuma venda registrada" detail="As vendas concluídas aparecerão aqui." />
            : <div className="table-wrap"><table><thead><tr><th>VENDA</th><th>CLIENTE</th><th>TOTAL</th><th>PAGAMENTO</th><th>DOCUMENTO</th><th>DATA</th><th>COMPROVANTE</th></tr></thead><tbody>
              {sales.map((sale) => <tr key={sale.id}>
                <td><strong>#{sale.sale_number}</strong></td><td>{sale.customer_name || "Consumidor"}</td><td>{formatCurrency(sale.total_amount)}</td>
                <td><span className="badge neutral">{paymentStatusName(sale.payment_status)}</span></td>
                <td>{sale.sale_type === "nfce" ? <span className="badge warning">NFC-e · {nfceStatusName(sale.nfce_status)}</span> : "Cupom avulso"}</td>
                <td>{new Intl.DateTimeFormat("pt-BR").format(new Date(sale.created_at))}</td>
                <td><button type="button" className="text-button" onClick={() => void printSale(sale)}>Imprimir 80 mm</button></td>
              </tr>)}
            </tbody></table></div>}
        </section>
        <section className="panel data-panel">
          <div className="panel-heading"><div><h2>Contas a receber <span className="heading-count">{receivables.length}</span></h2><p>Parcelas pendentes de boleto e venda fiada.</p></div></div>
          {receivablesAvailable === null ? <p className="field-hint">Carregando parcelas…</p> : !receivablesAvailable ? <p className="field-hint">Não foi possível carregar os saldos das parcelas.</p> : receivables.length === 0
            ? <EmptyState title="Sem parcelas pendentes" detail="Vendas a prazo aparecerão aqui para acompanhamento e baixa manual do recebimento." />
            : <div className="table-wrap"><table><thead><tr><th>CLIENTE</th><th>VENDA</th><th>PARCELA</th><th>VALOR</th><th>VENCIMENTO</th><th></th></tr></thead><tbody>
              {receivables.map((receivable) => <tr key={receivable.id}>
                <td>{receivable.customer_name}</td><td>#{receivable.sale_number}</td><td>{receivable.installment_number}</td>
                <td>{formatCurrency(receivable.financial_amount)}{receivable.settled_amount > 0 && <span className="field-hint"> · Saldo: {formatCurrency((Math.round(receivable.financial_amount * 100) - Math.round(receivable.settled_amount * 100)) / 100)}</span>}</td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(`${receivable.due_date}T00:00:00`))}</td>
                <td>{receivable.settled_amount >= receivable.financial_amount ? "Recebida; atualize a lista"
                  : receivable.settled_amount > 0 || Math.round(receivable.financial_amount * 100) !== Math.round(Number(receivable.amount) * 100)
                    ? "Solicite a baixa no financeiro"
                    : <button type="button" className="text-button" onClick={() => void handleReceiveInstallment(receivable.id)}>Confirmar recebimento</button>}</td>
              </tr>)}
            </tbody></table></div>}
        </section>
      </div>
    </>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <picture className="sidebar-logo"><source media="(max-width: 760px)" srcSet="/placetech-symbol.jpeg" />
          <img className="brand-lockup" src="/placetech.png" alt="Placetech Gestão" />
        </picture>
        <div className="sidebar-label">MENU PRINCIPAL</div>
        <nav className="nav-list" aria-label="Menu principal">
          {pages.filter((item) => item !== "Financeiro" || financeEnabled).map((item) => (
            <button key={item} className={`nav-item ${page === item ? "active" : ""}`} aria-label={item} title={item} onClick={() => { setPage(item); setQuery(""); }}>
              <Icon name={pageIcon[item]} /><span>{item}</span>
              {item === "Estoque" && lowStock.length > 0 && <span className="nav-count">{lowStock.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-status"><span className="status-dot" /> Conectado ao Supabase</div>
          <button className="account-row" onClick={() => void handleSignOut()} title="Sair da conta">
            <div className="avatar">{(session.user.email?.[0] ?? "U").toUpperCase()}</div>
            <span className="account-info"><strong>{session.user.email?.split("@")[0]}</strong><small>Minha conta</small></span>
            <Icon name="logout" />
          </button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb">Placetech <span>/</span> <strong>{page}</strong></div>
          <div className="topbar-right"><span className="today-label">{new Intl.DateTimeFormat("pt-BR", { dateStyle: "long" }).format(new Date())}</span><div className="avatar small">{(session.user.email?.[0] ?? "U").toUpperCase()}</div></div>
        </header>
        <section className="content">
          <div className="page-heading">
            <div><span className="eyebrow">PLACETECH GESTÃO</span><h1>{page}</h1><p>{pageDescription[page]}</p></div>
            {page === "Serviços" && <button className="button secondary" onClick={() => { setPage("Ordens de Serviço"); setQuery(""); }}>
              <Icon name="service" /> Ordens de Serviço
            </button>}
            {(page === "Clientes" || page === "Estoque") && <button className="button primary" onClick={() => openModal(page === "Clientes" ? "customer" : "product")}><Icon name="plus" />{page === "Clientes" ? "Novo cliente" : "Novo produto"}</button>}
          </div>

          {error && <div className="alert error page-alert"><span>{error}</span><button onClick={() => void loadData()}>Tentar novamente</button></div>}
          {loading && <div className="loading-inline">Atualizando informações…</div>}

          {page === "PDV" && salesCheckout()}
          {page === "NF-e" && <NfeDrafts supabase={supabase} customers={customers} products={products} />}
          {page === "Fornecedores" && <>
            <Suppliers supabase={supabase} />
            {financeEnabled && <SupplierCredits supabase={supabase} team={team} manager={canEditProduct} statement refresh={() => loadData(true)} />}
          </>}
          {page === "Compras" && <Purchases supabase={supabase} refreshAppData={loadData}
            registerProduct={(onCreated) => { purchaseProductCreated.current = onCreated; openModal("product"); }}
            financePreview={import.meta.env.VITE_FINANCE_DRAFT === "true"}
            canConfirmManual={["admin", "manager", "finance"].includes(financeRole)} />}
          {page === "Financeiro" && financeEnabled && <Finance initialDirection={financeDirection} supabase={supabase} userId={session.user.id} role={financeRole} refreshAppData={() => loadData(true)} />}
          {page === "Configurações" && <>
            <CompanySettings supabase={supabase} canEdit={canEditProduct} />
            <WorkOrderSettings supabase={supabase} canEdit={canEditProduct} />
            <section className="panel data-panel">
              <div className="panel-heading"><div><h2>Outras configurações dos módulos</h2><p>As opções abaixo serão disponibilizadas futuramente; as regras atuais permanecem em vigor.</p></div></div>
              <div className="settings-list">
                <article><h3>Clientes <span className="badge neutral">Futuramente</span></h3><p>Seleção de campos obrigatórios. Atualmente, nome, telefone e CPF/CNPJ continuam obrigatórios.</p></article>
                <article><h3>Estoque <span className="badge neutral">Futuramente</span></h3><p>Opção de venda com estoque zerado ou negativo no PDV. Atualmente, a venda continua limitada ao estoque disponível.</p></article>
                <article><h3>WhatsApp <span className="badge neutral">Futuramente</span></h3><p>Nas ordens de serviço, o envio continua manual: escolha uma mensagem na OS e confirme o envio no WhatsApp. Ainda não há conexão por QR Code nem envio automático.</p><p>Futuramente, uma única conexão poderá atender avisos de OS e financeiro, incluindo cobranças próximas do vencimento ou vencidas, confirmação de pagamento e envio de comprovantes. O financeiro ainda é experimental e esses avisos não estão disponíveis.</p></article>
                <article><h3>Emissão fiscal e certificado digital <span className="badge neutral">Futuramente</span></h3><p>A integração para cálculo e emissão de NF-e, NFC-e e NFS-e, incluindo o armazenamento seguro do certificado, ainda não está disponível. Não envie certificados ou senhas pelo cadastro.</p></article>
                <p>A edição das futuras configurações será restrita a administradores e gerentes.</p>
              </div>
            </section>
          </>}
          {page === "Ordens de Serviço" && supabase && <WorkOrders
            registerProduct={(onCreated) => { purchaseProductCreated.current = onCreated; openModal("product"); }}
            supabase={supabase}
            customers={customers}
            team={team}
            products={products}
            services={services}
            userId={session.user.id}
            role={team.find((member) => member.id === session.user.id)?.role ?? "staff"}
            refreshAppData={loadData}
          />}

          {page === "Visão geral" && (
            <>
              <div className="welcome-strip"><div><span className="welcome-icon">✦</span><span><strong>Bom trabalho, {session.user.email?.split("@")[0]}!</strong><small>Veja um resumo da sua operação hoje.</small></span></div><span className="welcome-date">{new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" }).format(new Date())}</span></div>
              {!team.some((m) => m.id === session.user.id) ? <p>Consultando perfil…</p> : <>
              {(canEditProduct || ["technician","finance"].includes(financeRole)) &&
                <RoleDashboard key={session.user.id + financeRole + dashboardRevision} supabase={supabase} role={financeRole} userId={session.user.id} navigate={(next,side)=>{
                  if(side) setFinanceDirection(side);
                  setPage(next);
                }} />}
              {!["technician","finance"].includes(financeRole) && <>
              <div className="stats-grid">
                <StatCard label="Clientes cadastrados" value={customers.length} icon="people" tone="blue" detail="Base de clientes" />
                <StatCard label="Produtos no catálogo" value={products.length} icon="box" tone="purple" detail="Itens cadastrados" />
                <StatCard label="Itens com estoque baixo" value={lowStock.length} icon="box" tone="amber" detail={lowStock.length ? "Precisam de atenção" : "Tudo em dia"} />
                <StatCard label="Pessoas na equipe" value={team.length} icon="team" tone="green" detail="Acessos cadastrados" />
              </div>
              <PartPurchases supabase={supabase} products={products} canPay={financeEnabled} refresh={async () => {
                setDashboardRevision((v) => v + 1);
                await loadData(true);
              }} />
              {canEditProduct && <SupplierCredits key={dashboardRevision} supabase={supabase} manager team={team} refresh={() => loadData(true)} />}
              <div className="dashboard-grid">
                <section className="panel inventory-panel">
                  <div className="panel-heading"><div><h2>Atenção ao estoque</h2><p>Produtos no limite ou abaixo do mínimo</p></div><button className="text-button" onClick={() => setPage("Estoque")}>Ver estoque <Icon name="arrow" /></button></div>
                  {lowStock.length === 0 ? <EmptyState title="Estoque em dia" detail="Quando algum produto atingir o mínimo, ele aparecerá aqui." /> : <div className="table-wrap"><table><thead><tr><th>PRODUTO</th><th>CATEGORIA</th><th>EM ESTOQUE</th><th>STATUS</th></tr></thead><tbody>{lowStock.slice(0, 5).map((product) => <tr key={product.id}><td><strong>{product.name}</strong><small className="cell-sub">{product.sku}</small></td><td>{product.category}</td><td>{product.stock} un.</td><td><span className="badge warning">Mínimo: {product.min_stock}</span></td></tr>)}</tbody></table></div>}
                </section>
                <section className="panel quick-panel">
                  <div className="panel-heading"><div><h2>Acesso rápido</h2><p>Cadastre o que você precisa</p></div></div>
                  <button className="quick-action" onClick={() => { setPage("Clientes"); openModal("customer"); }}><span className="quick-icon blue-bg"><Icon name="people" /></span><span><strong>Novo cliente</strong><small>Adicione um contato à base</small></span><Icon name="arrow" /></button>
                  <button className="quick-action" onClick={() => { setPage("Estoque"); openModal("product"); }}><span className="quick-icon purple-bg"><Icon name="box" /></span><span><strong>Novo produto</strong><small>Cadastre uma peça ou acessório</small></span><Icon name="arrow" /></button>
                  <div className="tip-card"><span>✦</span><p><strong>Dica para começar</strong><br />Cadastre seus produtos e clientes para acompanhar a operação por aqui.</p></div>
                </section>
              </div>
              </>}
              </>}
            </>
          )}

          {page === "Clientes" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Clientes <span className="heading-count">{filteredCustomers.length}</span></h2><p>Pesquise e mantenha os contatos da sua loja atualizados.</p></div></div>
            <div className="customer-list-controls">
              <div className="customer-list-tabs" role="group" aria-label="Tipo de cliente">
                <button type="button" className={customerTab === "all" ? "selected" : ""} aria-pressed={customerTab === "all"} onClick={() => setCustomerTab("all")}>Todos</button>
                <button type="button" className={customerTab === "individual" ? "selected" : ""} aria-pressed={customerTab === "individual"} onClick={() => setCustomerTab("individual")}>Pessoas físicas</button>
                <button type="button" className={customerTab === "company" ? "selected" : ""} aria-pressed={customerTab === "company"} onClick={() => setCustomerTab("company")}>Pessoas jurídicas</button>
              </div>
              <div className="customer-search-controls">
                <label>Pesquisar por
                  <select value={customerSearchField} onChange={(event) => setCustomerSearchField(event.target.value as CustomerSearchField)}>
                    <option value="all">Todos os dados</option>
                    <option value="name">Nome ou razão social</option>
                    <option value="document">CPF, CNPJ ou inscrição</option>
                    <option value="phone">Telefone</option>
                    <option value="email">E-mail</option>
                    <option value="address">Endereço ou CEP</option>
                  </select>
                </label>
                <SearchBox value={query} onChange={setQuery} placeholder="Nome, documento, telefone..." />
              </div>
            </div>
            {filteredCustomers.length === 0 ? <EmptyState title={query.trim() ? "Nenhum cliente encontrado" : customerTab !== "all" ? "Nenhum cliente nesta categoria" : "Sua lista de clientes está vazia"} detail={query.trim() ? "Confira o termo, o tipo de cliente e o campo de pesquisa." : "Cadastre um cliente para começar a organizar seus contatos."} action={!query.trim() ? <button className="button secondary" onClick={() => openModal("customer")}><Icon name="plus" /> Cadastrar cliente</button> : undefined} /> : <div className="table-wrap"><table>
              <thead><tr><th>CLIENTE</th><th>CPF/CNPJ</th><th>TELEFONE</th><th>E-MAIL</th><th>SITUAÇÃO</th><th>CADASTRADO EM</th><th>AÇÕES</th></tr></thead>
              <tbody>{filteredCustomers.map((customer) => <tr key={customer.id}>
                <td><div className="person-cell"><span className="person-avatar">{customer.name.charAt(0).toUpperCase()}</span><span><strong>{customer.name}</strong><small className="cell-sub">{customer.customer_type === "company" ? customer.trade_name || "Pessoa jurídica" : "Pessoa física"}</small></span></div></td>
                <td>{customer.tax_id ? formatTaxId(customer.tax_id, customer.customer_type) : "—"}</td><td>{customer.phone}</td><td>{customer.email || "—"}</td>
                <td><span className={`badge ${customer.is_active ? "neutral" : "warning"}`}>{customer.is_active ? "Ativo" : "Inativo"}</span></td>
                <td>{new Intl.DateTimeFormat("pt-BR").format(new Date(customer.created_at))}</td>
                <td><div className="customer-actions"><button type="button" className="text-button" onClick={() => setCustomerDetails(customer)}>Mostrar</button><button type="button" className="text-button" onClick={() => editCustomer(customer)}>Editar</button><button type="button" className="text-button customer-delete" onClick={() => { setDeleteError(""); setCustomerToDelete(customer); }}>Excluir</button></div></td>
              </tr>)}</tbody>
            </table></div>}
          </section>}

          {page === "Serviços" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Serviços cadastrados <span className="heading-count">{services.length}</span></h2><p>Gerencie os serviços oferecidos e seus valores, sem controle de estoque.</p></div><div className="service-heading-actions"><SearchBox value={query} onChange={setQuery} placeholder="Buscar serviço..." /><button className="button primary" onClick={() => openModal("service")}><Icon name="plus" /> Cadastrar serviço</button></div></div>
            {filteredServices.length === 0 ? <EmptyState title={query ? "Nenhum serviço encontrado" : "Nenhum serviço cadastrado"} detail={query ? "Tente buscar por outro nome." : "Cadastre os serviços oferecidos pela sua empresa."} /> : <div className="table-wrap"><table><thead><tr><th>SERVIÇO</th><th>VALOR</th></tr></thead><tbody>{filteredServices.map((service) => <tr key={service.id}><td><strong>{service.name}</strong></td><td>{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(service.price)}</td></tr>)}</tbody></table></div>}
          </section>}

          {page === "Estoque" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Produtos e peças <span className="heading-count">{products.length}</span></h2><p>Acompanhe estoque, preços e classificação fiscal dos produtos.</p></div><SearchBox value={query} onChange={setQuery} placeholder="Buscar produto, SKU, GTIN ou NCM..." /></div>
            <CatalogLink supabase={supabase} count={products.filter(p => p.catalog_visible).length} />
            {imageNotice && <div className={`alert ${imageNotice.warning ? "error" : "success"} sales-notice`} role={imageNotice.warning ? "alert" : "status"}>{imageNotice.message}</div>}
            {productImages.error && <div className="alert error sales-notice" role="alert">{productImages.error} <button type="button" className="text-button" onClick={() => void loadData()}>Tentar novamente</button></div>}
            {filteredProducts.length === 0 ? <EmptyState title={query ? "Nenhum produto encontrado" : "Seu catálogo está vazio"} detail={query ? "Tente buscar por nome, categoria, SKU, GTIN ou NCM." : "Cadastre peças e acessórios para acompanhar os níveis de estoque."} action={!query ? <button className="button secondary" onClick={() => openModal("product")}><Icon name="plus" /> Cadastrar produto</button> : undefined} /> : <div className="table-wrap"><table><thead><tr><th>IMAGEM</th><th>PRODUTO</th><th>CATEGORIA</th><th>SKU / GTIN</th><th>NCM / CEST</th><th>ESTOQUE</th><th>PREÇO DE VENDA</th><th>AÇÕES</th></tr></thead><tbody>{filteredProducts.map((product) => <tr key={product.id}><td><ProductThumbnail name={product.name} path={product.image_path} url={product.image_path ? productImages.urls[product.image_path] : undefined} /></td><td><strong>{product.name}</strong>{product.catalog_visible && <small className="catalog-tag">No catálogo</small>}{(product.brand || product.model) && <small className="cell-sub">{[product.brand, product.model].filter(Boolean).join(" · ")}</small>}</td><td>{product.category}</td><td><span className="sku">{product.sku}</span>{product.barcode && <small className="cell-sub">{product.barcode}</small>}</td><td>{product.ncm || "—"}{product.cest && <small className="cell-sub">{product.cest}</small>}</td><td><span className={product.stock <= product.min_stock ? "stock-low" : ""}>{product.stock} {product.unit}</span>{product.stock <= product.min_stock && <small className="cell-sub">Mínimo: {product.min_stock}</small>}</td><td>{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(product.sale_price)}</td><td>{canEditProduct ? <><button type="button" className="text-button" onClick={() => { setError(""); setProductImage(null); setEditingProduct(product); setModal("product"); }}>Editar produto</button>{" · "}<button type="button" className="text-button" onClick={() => { setImageNotice(null); setImageProduct(product); }}>{product.image_path ? "Alterar imagem" : "Adicionar imagem"}</button></> : "—"}</td></tr>)}</tbody></table></div>}
          </section>}

          {page === "Equipe" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Equipe <span className="heading-count">{team.length}</span></h2><p>Usuários com acesso ao sistema da sua loja.</p></div><CreateTeamUser supabase={supabase} role={financeRole} onCreated={loadData} /></div>
            {team.length === 0 ? <EmptyState title="Nenhum perfil encontrado" detail="Crie um usuário em Authentication → Users no Supabase. O perfil será criado automaticamente quando a migração estiver ativa." /> : <div className="table-wrap"><table><thead><tr><th>PESSOA</th><th>FUNÇÃO</th><th>DESDE</th></tr></thead><tbody>{team.map((member) => <tr key={member.id}><td><div className="person-cell"><span className="person-avatar">{member.full_name.charAt(0).toUpperCase()}</span><strong>{member.full_name}</strong></div></td><td><span className="badge neutral">{roleName(member.role)}</span></td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(member.created_at))}</td></tr>)}</tbody></table></div>}
          </section>}
        </section>
      </main>

      {imageProduct && supabase && <ProductImageEditor supabase={supabase} product={imageProduct} imageUrl={imageProduct.image_path ? productImages.urls[imageProduct.image_path] : undefined} onClose={() => setImageProduct(null)} onUpdated={async (warning) => { setImageProduct(null); await loadData(); setImageNotice({ message: warning ?? "Imagem do produto atualizada.", warning: Boolean(warning) }); }} />}
      {modal && <div className="modal-backdrop" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setModal(null); }}><form className={`modal-card ${modal === "customer" ? "customer-modal" : modal === "product" ? "product-modal" : ""}`} onSubmit={handleSave}>
        <div className="modal-heading"><div><span className="eyebrow">CADASTRO</span><h2>{modal === "customer" ? editingCustomer ? "Editar cliente" : "Novo cliente" : modal === "product" ? editingProduct ? "Editar produto" : "Novo produto" : "Novo serviço"}</h2></div><button type="button" className="icon-button" aria-label="Fechar" disabled={saving} onClick={() => setModal(null)}><Icon name="close" /></button></div>
        {modal === "customer" ? <>
          <input type="hidden" name="customer_type" value={customerDraft.customer_type} />
          <div className="customer-type-switch" role="group" aria-label="Tipo de pessoa">
            <button type="button" className={customerDraft.customer_type === "individual" ? "selected" : ""} aria-pressed={customerDraft.customer_type === "individual"} onClick={() => updateCustomerType("individual")}>Pessoa física</button>
            <button type="button" className={customerDraft.customer_type === "company" ? "selected" : ""} aria-pressed={customerDraft.customer_type === "company"} onClick={() => updateCustomerType("company")}>Pessoa jurídica</button>
          </div>
          <section className="form-section">
            <div className="form-section-heading"><h3>Identificação fiscal</h3><span>Dados para cadastro e emissão de nota</span></div>
            <div className="customer-grid">
              <label>{customerDraft.customer_type === "company" ? "CNPJ" : "CPF"} <span className="optional">(obrigatório)</span>
                <CustomerDocumentInput supabase={supabase} name="tax_id" required kind={customerDraft.customer_type} value={customerDraft.tax_id} excludeId={editingCustomer?.id}
                  onChange={(value) => updateCustomerField("tax_id", value)}
                  onFound={(customer) => {
                    setModal(null);
                    if (page === "PDV") setSaleCustomerId(customer.id);
                    else { setPage("Clientes"); setCustomerTab("all"); setCustomerSearchField("name"); setQuery(customer.name); }
                    void loadData();
                  }} />
                {customerDraft.customer_type === "company" && <span className="field-hint">Ao informar o CNPJ, consultamos dados públicos na BrasilAPI para preencher os campos.</span>}
                {customerDraft.customer_type === "company" && cnpjLookup.message && <span className={`lookup-message ${cnpjLookup.status}`} role="status" aria-live="polite">{cnpjLookup.message}</span>}
              </label>
              <label className="span-2">{customerDraft.customer_type === "company" ? "Razão social" : "Nome completo"}
                <input name="name" value={customerDraft.name} onChange={(event) => updateCustomerField("name", event.target.value)} required maxLength={120} placeholder={customerDraft.customer_type === "company" ? "Razão social da empresa" : "Ex.: Ana Oliveira"} autoComplete={customerDraft.customer_type === "company" ? "organization" : "name"} />
              </label>
              {customerDraft.customer_type === "company" && <>
                <label>Nome fantasia <span className="optional">(opcional)</span>
                  <input name="trade_name" value={customerDraft.trade_name} onChange={(event) => updateCustomerField("trade_name", event.target.value)} maxLength={120} placeholder="Nome comercial" />
                </label>
                <label>Inscrição estadual (IE) <span className="optional">(opcional)</span>
                  <input name="state_registration" value={customerDraft.state_registration} onChange={(event) => updateCustomerField("state_registration", event.target.value)} maxLength={30} placeholder="Número da IE" />
                </label>
                <label>Inscrição municipal (IM) <span className="optional">(opcional)</span>
                  <input name="municipal_registration" value={customerDraft.municipal_registration} onChange={(event) => updateCustomerField("municipal_registration", event.target.value)} maxLength={30} placeholder="Número da IM" />
                </label>
                <label>Situação no ICMS <span className="optional">(opcional)</span>
                  <select name="icms_registration_status" value={customerDraft.icms_registration_status} onChange={(event) => updateCustomerField("icms_registration_status", event.target.value)}>
                    <option value="">Selecione se souber</option>
                    <option value="taxpayer">Contribuinte</option>
                    <option value="exempt">Isento</option>
                    <option value="non_taxpayer">Não contribuinte</option>
                  </select>
                </label>
              </>}
            </div>
          </section>
          <section className="form-section">
            <div className="form-section-heading"><h3>Contato</h3><span>Telefone e e-mail para comunicação</span></div>
            <div className="customer-grid">
              <label>Telefone<input name="phone" type="tel" value={customerDraft.phone} onChange={(event) => updateCustomerField("phone", event.target.value)} required maxLength={30} placeholder="(11) 99999-9999" autoComplete="tel" /></label>
              <label>E-mail <span className="optional">(opcional)</span><input name="email" type="email" value={customerDraft.email} onChange={(event) => updateCustomerField("email", event.target.value)} maxLength={254} placeholder="contato@empresa.com.br" autoComplete="email" /></label>
            </div>
          </section>
          <section className="form-section">
            <div className="form-section-heading"><h3>Endereço</h3><span>Preencha para os dados fiscais da nota</span></div>
            <div className="customer-grid">
              <label>CEP<input name="postal_code" value={customerDraft.postal_code} onChange={(event) => updateCustomerField("postal_code", event.target.value)} inputMode="numeric" maxLength={9} placeholder="00000-000" autoComplete="postal-code" /><span className="field-hint">O CEP será consultado no ViaCEP.</span>{postalLookup.message && <span className={`lookup-message ${postalLookup.status}`} role="status" aria-live="polite">{postalLookup.message}</span>}</label>
              <label>Estado (UF)<input name="state" value={customerDraft.state} onChange={(event) => updateCustomerField("state", event.target.value.toUpperCase().slice(0, 2))} maxLength={2} placeholder="SP" autoComplete="address-level1" /></label>
              <label className="span-2">Logradouro<input name="street" value={customerDraft.street} onChange={(event) => updateCustomerField("street", event.target.value)} maxLength={160} placeholder="Rua, avenida..." autoComplete="street-address" /></label>
              <label>Número<input name="number" value={customerDraft.number} onChange={(event) => updateCustomerField("number", event.target.value)} maxLength={20} placeholder="123" /></label>
              <label>Complemento <span className="optional">(opcional)</span><input name="complement" value={customerDraft.complement} onChange={(event) => updateCustomerField("complement", event.target.value)} maxLength={100} placeholder="Sala, conjunto..." /></label>
              <label>Bairro<input name="neighborhood" value={customerDraft.neighborhood} onChange={(event) => updateCustomerField("neighborhood", event.target.value)} maxLength={100} placeholder="Bairro" autoComplete="address-level3" /></label>
              <label>Cidade<input name="city" value={customerDraft.city} onChange={(event) => updateCustomerField("city", event.target.value)} maxLength={100} placeholder="Cidade" autoComplete="address-level2" /></label>
              <label>Código IBGE do município <span className="optional">(opcional)</span><input name="ibge_code" value={customerDraft.ibge_code} onChange={(event) => updateCustomerField("ibge_code", event.target.value)} inputMode="numeric" maxLength={7} placeholder="Código do município" /></label>
            </div>
          </section>
          <label className="customer-inactive"><input type="checkbox" checked={customerInactive} onChange={(event) => setCustomerInactive(event.target.checked)} /> Cliente inativo</label>
          <p className="field-hint">Clientes inativos não podem ser selecionados em novas vendas ou ordens de serviço.</p>
          <p className="fiscal-note">Revise os dados antes de emitir: exigências fiscais variam conforme a operação, a UF, o município e o emissor de notas.</p>
        </> : modal === "product" ? <CatalogEditor client={supabase} product={editingProduct} products={products} files={galleryFiles} saving={saving} enabled={canEditProduct}>
          {!editingProduct && (canEditProduct ? <ProductImagePicker file={productImage} onChange={setProductImage} disabled={saving} /> : <p className="field-hint">A imagem poderá ser adicionada por um gerente ou administrador após o cadastro.</p>)}
          <section className="form-section">
            <div className="form-section-heading"><h3>Identificação do produto</h3><span>Dados comerciais e de rastreio</span></div>
            <div className="customer-grid">
              <label className="span-2">Nome do produto<input name="name" required maxLength={120} defaultValue={editingProduct?.name ?? ""} placeholder="Ex.: Película para iPhone 15" /></label>
              <label>SKU<input name="sku" required maxLength={40} defaultValue={editingProduct?.sku ?? ""} placeholder="PEL-IP15" /></label>
              <label>Categoria<input name="category" required maxLength={60} defaultValue={editingProduct?.category ?? ""} placeholder="Acessórios" /></label>
              <label>GTIN / EAN <span className="optional">(opcional)</span><input name="barcode" defaultValue={editingProduct?.barcode ?? ""} inputMode="numeric" maxLength={14} pattern="([0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})" title="Use um GTIN de 8, 12, 13 ou 14 dígitos." placeholder="Código de barras" /></label>
              <label>Marca <span className="optional">(opcional)</span><input name="brand" defaultValue={editingProduct?.brand ?? ""} maxLength={80} placeholder="Marca do produto" /></label>
              <label>Modelo <span className="optional">(opcional)</span><input name="model" defaultValue={editingProduct?.model ?? ""} maxLength={80} placeholder="Modelo ou referência" /></label>
            </div>
          </section>
          <section className="form-section">
            <div className="form-section-heading"><h3>Estoque e comercial</h3><span>Unidades e valores do produto</span></div>
            <div className="customer-grid">
              {editingProduct ? <p className="field-hint">Quantidade atual: {editingProduct.stock} {editingProduct.unit}. Alterada pelas movimentações de compras, vendas e OS.</p> : (page === "Compras" || page === "Ordens de Serviço")
                ? <p className="field-hint">O cadastro será salvo agora com estoque zero. A entrada será feita ao conferir o recebimento.</p>
                : <label>Quantidade em estoque<input name="stock" type="number" required min="0" step="1" defaultValue="0" /></label>}
              <label>Estoque mínimo<input name="min_stock" type="number" required min="0" step="1" defaultValue={editingProduct?.min_stock ?? 2} /></label>
              <label>Unidade de venda<input name="unit" required maxLength={6} defaultValue={editingProduct?.unit ?? "UN"} placeholder="UN" /></label>
              <label>Unidade tributável<input name="tax_unit" required maxLength={6} defaultValue={editingProduct?.tax_unit ?? "UN"} placeholder="UN" /></label>
              <label>Conversão para unidade tributável<input name="tax_conversion_factor" type="number" required min="0.000001" step="0.000001" defaultValue={editingProduct?.tax_conversion_factor ?? 1} /></label>
              <label>Custo de aquisição (R$)<input name="cost_price" type="number" required min="0" step="0.01" defaultValue={editingProduct?.cost_price ?? 0} /></label>
              <label>Preço de venda (R$)<input name="sale_price" type="number" required min="0" step="0.01" defaultValue={editingProduct?.sale_price ?? ""} placeholder="0,00" /></label>
            </div>
          </section>
          {editingProduct && <ProductPurchaseHistory key={editingProduct.id} supabase={supabase}
            productId={editingProduct.id} team={team} />}
          <section className="form-section">
            <div className="form-section-heading"><h3>Classificação fiscal atual</h3><span>Preencha conforme orientação contábil</span></div>
            <div className="customer-grid">
              <label>NCM <span className="optional">(8 dígitos)</span><input name="ncm" defaultValue={editingProduct?.ncm ?? ""} inputMode="numeric" maxLength={8} pattern="[0-9]{8}" title="O NCM deve conter 8 dígitos numéricos." placeholder="00000000" /></label>
              <label>CEST <span className="optional">(7 dígitos, se aplicável)</span><input name="cest" defaultValue={editingProduct?.cest ?? ""} inputMode="numeric" maxLength={7} pattern="[0-9]{7}" title="O CEST deve conter 7 dígitos numéricos." placeholder="0000000" /></label>
              <label>Origem da mercadoria
                <select name="icms_origin" defaultValue={editingProduct?.icms_origin ?? ""}>
                  <option value="">Não informada</option>
                  <option value="0">0 — Nacional</option>
                  <option value="1">1 — Importação direta</option>
                  <option value="2">2 — Importada, adquirida no mercado interno</option>
                  <option value="3">3 — Nacional com conteúdo de importação acima de 40%</option>
                  <option value="4">4 — Nacional, produção conforme processo básico</option>
                  <option value="5">5 — Nacional com conteúdo de importação até 40%</option>
                  <option value="6">6 — Importação direta sem similar nacional</option>
                  <option value="7">7 — Importada, adquirida no mercado interno, sem similar nacional</option>
                  <option value="8">8 — Nacional com conteúdo de importação acima de 70%</option>
                </select>
              </label>
              <label>CST do ICMS <span className="optional">(2 dígitos)</span><input name="icms_cst" defaultValue={editingProduct?.icms_cst ?? ""} inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do ICMS deve conter 2 dígitos." placeholder="00" /></label>
              <label>CSOSN <span className="optional">(3 dígitos, Simples Nacional)</span><input name="icms_csosn" defaultValue={editingProduct?.icms_csosn ?? ""} inputMode="numeric" maxLength={3} pattern="[0-9]{3}" title="O CSOSN deve conter 3 dígitos." placeholder="102" /></label>
              <label>CST do IPI <span className="optional">(2 dígitos)</span><input name="ipi_cst" defaultValue={editingProduct?.ipi_cst ?? ""} inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do IPI deve conter 2 dígitos." placeholder="50" /></label>
              <label>CST do PIS <span className="optional">(2 dígitos)</span><input name="pis_cst" defaultValue={editingProduct?.pis_cst ?? ""} inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do PIS deve conter 2 dígitos." placeholder="01" /></label>
              <label>CST do COFINS <span className="optional">(2 dígitos)</span><input name="cofins_cst" defaultValue={editingProduct?.cofins_cst ?? ""} inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do COFINS deve conter 2 dígitos." placeholder="01" /></label>
            </div>
          </section>
          <section className="form-section">
            <div className="form-section-heading"><h3>Reforma Tributária — IBS e CBS</h3><span>Classificação, sem alíquotas predefinidas</span></div>
            <div className="customer-grid">
              <label>CST do IBS/CBS <span className="optional">(3 dígitos)</span><input name="ibs_cbs_cst" defaultValue={editingProduct?.ibs_cbs_cst ?? ""} inputMode="numeric" maxLength={3} pattern="[0-9]{3}" title="O CST do IBS/CBS deve conter 3 dígitos." placeholder="000" /></label>
              <label>cClassTrib <span className="optional">(6 dígitos)</span><input name="cclasstrib" defaultValue={editingProduct?.cclasstrib ?? ""} inputMode="numeric" maxLength={6} pattern="[0-9]{6}" title="O cClassTrib deve conter 6 dígitos." placeholder="000000" /></label>
            </div>
            <span className="field-hint">Confira a tabela oficial vigente de <a href="https://dfe-portal.svrs.rs.gov.br/Cff/ClassificacaoTributaria" target="_blank" rel="noreferrer">CST e classificação tributária</a> antes de preencher.</span>
          </section>
          <p className="fiscal-note">Os códigos do produto não definem sozinhos a tributação: CFOP, alíquotas, cálculos e regras dependem do regime da empresa, UF, operação e modelo de documento. Este cadastro não emite nem transmite NF-e/NFC-e à SEFAZ; revise os dados com a contabilidade.</p>
        </CatalogEditor> : <>
          <label>Nome do serviço<input name="name" required maxLength={120} placeholder="Ex.: Troca de tela" /></label>
          <label>Valor (R$)<input name="price" type="number" required min="0" step="0.01" placeholder="0,00" /></label>
        </>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => setModal(null)}>Cancelar</button><button className="button primary" disabled={saving || (modal === "customer" && (cnpjLookup.status === "loading" || postalLookup.status === "loading"))}>{saving ? "Salvando…" : modal === "customer" && cnpjLookup.status === "loading" ? "Consultando CNPJ…" : modal === "customer" && postalLookup.status === "loading" ? "Consultando CEP…" : "Salvar cadastro"}</button></div>
      </form></div>}
      {customerDetails && <CustomerDetails supabase={supabase} customer={customerDetails}
        canReadOrders={team.some((member) => member.id === session.user.id && ["admin", "manager", "technician", "sales", "staff", "attendant"].includes(member.role))}
        paymentStatusName={paymentStatusName} nfceStatusName={nfceStatusName}
        onClose={() => setCustomerDetails(null)} onEdit={() => editCustomer(customerDetails)} />}
      {customerToDelete && <div className="modal-backdrop"><section className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="delete-customer-title">
        <h2 id="delete-customer-title">Excluir cliente?</h2>
        <p>Excluir {customerToDelete.name}? Clientes com vendas, ordens de serviço, rascunhos de NF-e ou contas vinculadas não podem ser excluídos; você pode inativá-los.</p>
        {deleteError && <div className="alert error" role="alert">{deleteError}</div>}
        <div className="modal-actions"><button type="button" className="button secondary" disabled={deletingCustomer} onClick={() => setCustomerToDelete(null)}>Cancelar</button><button type="button" className="button primary" disabled={deletingCustomer} onClick={() => void deleteCustomer()}>{deletingCustomer ? "Excluindo…" : "Excluir cliente"}</button></div>
      </section></div>}
      {customerToUpdate && <CustomerDocumentUpdate supabase={supabase} customer={customerToUpdate} onClose={() => setCustomerToUpdate(null)}
        onUpdated={(updated) => {
          setCustomers((current) => current.map((customer) => customer.id === updated.id ? { ...customer, ...updated } : customer));
          setSaleCustomerId(updated.id);
          setCustomerToUpdate(null);
          setSaleError("");
          void loadData();
        }} />}
    </div>
  );
}

function StatCard({ label, value, icon, tone, detail }: { label: string; value: number; icon: string; tone: string; detail: string }) {
  return <article className="stat-card"><div className={`stat-icon ${tone}`}><Icon name={icon} /></div><span className="stat-label">{label}</span><strong className="stat-value">{value.toLocaleString("pt-BR")}</strong><span className="stat-detail">{detail}</span></article>;
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return <label className="search-box"><Icon name="search" /><input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} /><span className="sr-only">Buscar</span></label>;
}

function EmptyState({ title, detail, action }: { title: string; detail: string; action?: React.ReactNode }) {
  return <div className="empty-state"><div className="empty-icon"><Icon name="box" /></div><h3>{title}</h3><p>{detail}</p>{action}</div>;
}

function roleName(role: string) {
  const names: Record<string, string> = { admin: "Administrador", manager: "Gerente", technician: "Técnico", finance: "Financeiro", attendant: "Atendente", sales: "Vendas", staff: "Equipe" };
  return names[role] ?? role;
}

function paymentStatusName(status: Sale["payment_status"]) {
  const names: Record<Sale["payment_status"], string> = { paid: "Pago", partial: "Parcial", pending: "Pendente" };
  return names[status];
}

function nfceStatusName(status: Sale["nfce_status"]) {
  const names: Record<Sale["nfce_status"], string> = {
    not_requested: "Não solicitada",
    awaiting_provider: "Aguardando integração",
    processing: "Em processamento",
    authorized: "Autorizada",
    rejected: "Rejeitada",
    cancelled: "Cancelada",
  };
  return names[status];
}

export default App;
