import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient, Session, SupabaseClient } from "@supabase/supabase-js";

declare global {
  interface ImportMetaEnv {
    readonly VITE_SUPABASE_URL?: string;
    readonly VITE_SUPABASE_ANON_KEY?: string;
  }
  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

type Page = "Visão geral" | "Clientes" | "Serviços" | "Estoque" | "Equipe";
type ModuleKey = "overview" | "customers" | "services" | "stock" | "team";
type AccessLevel = "none" | "read" | "manage";
type DataPermissionKey = "customer_sensitive" | "product_cost";
type CustomerKind = "individual" | "company";
type CustomerDraftField = Exclude<keyof CustomerDraft, "customer_type">;
type Customer = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  customer_type: CustomerKind;
  tax_id: string | null;
  trade_name: string | null;
  created_at: string;
};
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
type Product = {
  id: string;
  name: string;
  sku: string;
  category: string;
  stock: number;
  min_stock: number;
  sale_price: number;
  cost_price: number | null;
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
  email?: string | null;
  role: string;
  created_at: string;
  must_change_password?: boolean;
};
type TeamDraft = {
  user_id: string | null;
  full_name: string;
  email: string;
  temporary_password: string;
  confirm_password: string;
  role: string;
  modules: Record<ModuleKey, AccessLevel>;
  dataPermissions: Record<DataPermissionKey, boolean>;
};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const supabase: SupabaseClient | null =
  supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
const pages: Page[] = ["Visão geral", "Clientes", "Serviços", "Estoque", "Equipe"];
const moduleOptions: Array<{ key: ModuleKey; label: string }> = [
  { key: "overview", label: "Visão geral" },
  { key: "customers", label: "Clientes" },
  { key: "services", label: "Serviços" },
  { key: "stock", label: "Estoque" },
  { key: "team", label: "Equipe" },
];

function emptyTeamDraft(member?: Profile): TeamDraft {
  return {
    user_id: member?.id ?? null,
    full_name: member?.full_name ?? "",
    email: "",
    temporary_password: "",
    confirm_password: "",
    role: member?.role ?? "staff",
    modules: { overview: "none", customers: "none", services: "none", stock: "none", team: "none" },
    dataPermissions: { customer_sensitive: false, product_cost: false },
  };
}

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

function documentDigits(value: string) {
  return value.replace(/\D/g, "");
}

function formatTaxId(value: string, customerType: CustomerKind) {
  const maxLength = customerType === "company" ? 14 : 11;
  const normalized = (customerType === "company"
    ? value.toUpperCase().replace(/[^A-Z0-9]/g, "")
    : documentDigits(value)
  ).slice(0, maxLength);
  if (customerType === "company") {
    return normalized
      .replace(/^([A-Z0-9]{2})([A-Z0-9])/, "$1.$2")
      .replace(/^([A-Z0-9]{2})\.([A-Z0-9]{3})([A-Z0-9])/, "$1.$2.$3")
      .replace(/\.([A-Z0-9]{3})([A-Z0-9])/, ".$1/$2")
      .replace(/([A-Z0-9]{4})([A-Z0-9]{1,2})$/, "$1-$2");
  }
  return normalized
    .replace(/^(\d{3})(\d)/, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
}

function normalizeTaxId(value: string, customerType: CustomerKind) {
  return customerType === "company"
    ? value.toUpperCase().replace(/[^A-Z0-9]/g, "")
    : documentDigits(value);
}

function isValidCpf(value: string) {
  const cpf = documentDigits(value);
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const calculateDigit = (source: string, factor: number) => {
    const sum = [...source].reduce((total, digit, index) => total + Number(digit) * (factor - index), 0);
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };
  return calculateDigit(cpf.slice(0, 9), 10) === Number(cpf[9])
    && calculateDigit(cpf.slice(0, 10), 11) === Number(cpf[10]);
}

function isValidCnpj(value: string) {
  const cnpj = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z0-9]{12}\d{2}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const characterValues = [...cnpj].map((character) => character.charCodeAt(0) - 48);
  const calculateDigit = (source: number[], weights: number[]) => {
    const sum = source.reduce((total, digit, index) => total + digit * weights[index], 0);
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const firstDigit = calculateDigit(characterValues.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const secondDigit = calculateDigit([...characterValues.slice(0, 12), firstDigit], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return firstDigit === characterValues[12] && secondDigit === characterValues[13];
}

function formatPostalCode(value: string) {
  const digits = documentDigits(value).slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
}

function formatPhone(value: string) {
  const digits = documentDigits(value);
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function recordString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    home: "M3 10.5 12 3l9 7.5M5 9v11h14V9M9 20v-6h6v6",
    people: "M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m6-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm6-7.9a4 4 0 0 1 0 7.8M20 21v-2a4 4 0 0 0-3-3.87",
    box: "m12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8m-9 5v9",
    service: "M9 6.75h6m-6 4.5h6m-6 4.5h3m8.25-9.75A2.25 2.25 0 0 0 18 3.75H6A2.25 2.25 0 0 0 3.75 6v12A2.25 2.25 0 0 0 6 20.25h12A2.25 2.25 0 0 0 20.25 18V6Z",
    team: "M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m6-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm7-5h6m-3-3v6",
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
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(!supabase);
  const [page, setPage] = useState<Page>("Visão geral");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [team, setTeam] = useState<Profile[]>([]);
  const [currentProfile, setCurrentProfile] = useState<Profile | null>(null);
  const [currentModuleAccess, setCurrentModuleAccess] = useState<Record<ModuleKey, AccessLevel>>(emptyTeamDraft().modules);
  const [currentDataAccess, setCurrentDataAccess] = useState<Record<DataPermissionKey, boolean>>(emptyTeamDraft().dataPermissions);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState<"customer" | "product" | "service" | null>(null);
  const [saving, setSaving] = useState(false);
  const [teamDraft, setTeamDraft] = useState<TeamDraft | null>(null);
  const [teamSaving, setTeamSaving] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState({ password: "", confirmation: "" });
  const [customerDraft, setCustomerDraft] = useState<CustomerDraft>(emptyCustomerDraft);
  const [cnpjLookup, setCnpjLookup] = useState<CnpjLookup>({ status: "idle", message: "" });
  const manualCustomerFields = useRef(new Set<CustomerDraftField>());
  const autoFilledCustomerFields = useRef(new Set<CustomerDraftField>());
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);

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

  const loadData = useCallback(async () => {
    if (!supabase || !session) return;
    setLoading(true);
    setError("");
    const { data: profileData, error: profileError } = await supabase
      .from("profiles")
      .select("id,full_name,role,created_at,must_change_password")
      .eq("id", session.user.id)
      .maybeSingle();
    if (profileError || !profileData) {
      setError(`Não foi possível carregar seu perfil: ${profileError?.message ?? "perfil não encontrado"}.`);
      setLoading(false);
      return;
    }
    setCurrentProfile(profileData);
    if (profileData.must_change_password) {
      setCustomers([]);
      setProducts([]);
      setServices([]);
      setTeam([]);
      setLoading(false);
      return;
    }

    const [customerResult, productResult, serviceResult, teamResult, modulePermissionResult, dataPermissionResult] = await Promise.all([
      supabase.from("customer_directory").select("id,name,phone,email,customer_type,tax_id,trade_name,created_at").order("created_at", { ascending: false }),
      supabase.from("product_catalog").select("id,name,sku,category,stock,min_stock,sale_price,cost_price,barcode,brand,model,unit,tax_unit,tax_conversion_factor,ncm,cest,icms_origin,icms_cst,icms_csosn,ipi_cst,pis_cst,cofins_cst,ibs_cbs_cst,cclasstrib").order("name"),
      supabase.from("service_catalog").select("id,name,price").order("name"),
      supabase.from("team_directory").select("id,full_name,email,role,created_at").order("created_at"),
      supabase.from("user_module_permissions").select("module_key,access_level").eq("user_id", session.user.id),
      supabase.from("user_data_permissions").select("data_key,can_view").eq("user_id", session.user.id),
    ]);
    const issue = customerResult.error ?? productResult.error ?? serviceResult.error ?? teamResult.error ?? modulePermissionResult.error ?? dataPermissionResult.error;
    if (issue) {
      setError(`Falha ao carregar os dados: ${issue.message}. Confira se a migração do Supabase foi aplicada.`);
    } else {
      setCustomers(customerResult.data ?? []);
      setProducts(productResult.data ?? []);
      setServices(serviceResult.data ?? []);
      setTeam(teamResult.data ?? []);
      const nextModuleAccess = emptyTeamDraft().modules;
      for (const permission of modulePermissionResult.data ?? []) {
        if (moduleOptions.some(({ key }) => key === permission.module_key)) {
          nextModuleAccess[permission.module_key as ModuleKey] = permission.access_level as AccessLevel;
        }
      }
      setCurrentModuleAccess(nextModuleAccess);
      const nextDataAccess = emptyTeamDraft().dataPermissions;
      for (const permission of dataPermissionResult.data ?? []) {
        const dataKey = String(permission.data_key);
        if (dataKey === "customer_sensitive" || dataKey === "product_cost") {
          nextDataAccess[dataKey as DataPermissionKey] = Boolean(permission.can_view);
        }
      }
      setCurrentDataAccess(nextDataAccess);
    }
    setLoading(false);
  }, [session]);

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
          const response = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${encodeURIComponent(cnpj)}`, {
            signal: controller.signal,
          });
          if (response.status === 404) throw new Error("CNPJ não encontrado na consulta pública.");
          if (!response.ok) throw new Error("Consulta temporariamente indisponível. Você pode preencher os dados manualmente.");
          const result: unknown = await response.json();
          if (controller.signal.aborted) return;
          if (!isRecord(result)) throw new Error("A consulta retornou dados em formato inesperado.");

          const fields: Array<[CustomerDraftField, string]> = [
            ["name", recordString(result, "razao_social")],
            ["trade_name", recordString(result, "nome_fantasia")],
            ["phone", formatPhone(recordString(result, "ddd_telefone_1"))],
            ["email", recordString(result, "email")],
            ["postal_code", formatPostalCode(recordString(result, "cep"))],
            ["street", recordString(result, "logradouro")],
            ["number", recordString(result, "numero")],
            ["complement", recordString(result, "complemento")],
            ["neighborhood", recordString(result, "bairro")],
            ["city", recordString(result, "municipio")],
            ["state", recordString(result, "uf").toUpperCase()],
            ["ibge_code", recordString(result, "codigo_municipio_ibge")],
          ];
          setCustomerDraft((current) => {
            if (current.customer_type !== "company" || normalizeTaxId(current.tax_id, "company") !== cnpj) return current;
            const updated = { ...current };
            for (const [field, value] of fields) {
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
  }, [customerDraft.customer_type, customerDraft.tax_id, modal]);

  const filteredCustomers = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("pt-BR");
    if (!value) return customers;
    return customers.filter((customer) =>
      [customer.name, customer.trade_name ?? "", customer.phone, customer.email ?? "", customer.tax_id ?? ""]
        .some((field) => field.toLocaleLowerCase("pt-BR").includes(value)),
    );
  }, [customers, query]);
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
  const isAdmin = currentProfile?.role === "admin" && !currentProfile.must_change_password;
  const moduleForPage: Record<Page, ModuleKey> = {
    "Visão geral": "overview",
    Clientes: "customers",
    Serviços: "services",
    Estoque: "stock",
    Equipe: "team",
  };
  const canAccessPage = (target: Page) => isAdmin || currentModuleAccess[moduleForPage[target]] !== "none";
  const canManageModule = (module: ModuleKey) => isAdmin || currentModuleAccess[module] === "manage";
  const availablePages = pages.filter(canAccessPage);
  const canViewCustomerSensitive = isAdmin || currentDataAccess.customer_sensitive;
  const canViewProductCost = isAdmin || currentDataAccess.product_cost;
  const updateTeamModule = (module: ModuleKey, enabled: boolean, currentLevel: AccessLevel) => {
    setTeamDraft((current) => current ? {
      ...current,
      modules: { ...current.modules, [module]: enabled ? currentLevel === "none" ? "read" : currentLevel : "none" },
    } : current);
  };
  const updateTeamModuleLevel = (module: ModuleKey, level: AccessLevel) => {
    setTeamDraft((current) => current ? { ...current, modules: { ...current.modules, [module]: level } } : current);
  };
  const updateTeamDataPermission = (permission: DataPermissionKey, enabled: boolean) => {
    setTeamDraft((current) => current ? {
      ...current,
      dataPermissions: { ...current.dataPermissions, [permission]: enabled },
    } : current);
  };

  useEffect(() => {
    if (currentProfile && !currentProfile.must_change_password && !canAccessPage(page) && availablePages.length > 0) {
      setPage(availablePages[0]);
    }
  }, [currentProfile, currentModuleAccess, page]);

  function openModal(type: "customer" | "product" | "service") {
    if (type === "customer") {
      setCustomerDraft(emptyCustomerDraft());
      setCnpjLookup({ status: "idle", message: "" });
      manualCustomerFields.current.clear();
      autoFilledCustomerFields.current.clear();
    }
    setModal(type);
  }

  function updateCustomerField(field: CustomerDraftField, value: string) {
    manualCustomerFields.current.add(field);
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

  async function handleInitialPasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !currentProfile?.must_change_password) return;
    if (passwordDraft.password.length < 12) {
      setError("A nova senha deve ter pelo menos 12 caracteres.");
      return;
    }
    if (passwordDraft.password !== passwordDraft.confirmation) {
      setError("As senhas não são iguais.");
      return;
    }
    setSaving(true);
    setError("");
    const { error: changeError } = await supabase.functions.invoke("complete-initial-password", {
      body: { new_password: passwordDraft.password },
    });
    if (changeError) {
      setError(`Não foi possível atualizar a senha: ${changeError.message}`);
    } else {
      setPasswordDraft({ password: "", confirmation: "" });
      await loadData();
    }
    setSaving(false);
  }

  async function openTeamPermissions(member: Profile) {
    if (!supabase || currentProfile?.role !== "admin") return;
    setError("");
    const [moduleResult, dataResult] = await Promise.all([
      supabase.from("user_module_permissions").select("module_key,access_level").eq("user_id", member.id),
      supabase.from("user_data_permissions").select("data_key,can_view").eq("user_id", member.id),
    ]);
    const issue = moduleResult.error ?? dataResult.error;
    if (issue) {
      setError(`Não foi possível carregar as permissões: ${issue.message}`);
      return;
    }
    const draft = emptyTeamDraft(member);
    for (const permission of moduleResult.data ?? []) {
      if (moduleOptions.some(({ key }) => key === permission.module_key)) {
        draft.modules[permission.module_key as ModuleKey] = permission.access_level as AccessLevel;
      }
    }
    for (const permission of dataResult.data ?? []) {
      const dataKey = String(permission.data_key);
      if (dataKey === "customer_sensitive" || dataKey === "product_cost") {
        draft.dataPermissions[dataKey as DataPermissionKey] = Boolean(permission.can_view);
      }
    }
    setTeamDraft(draft);
  }

  async function handleSaveTeamMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || currentProfile?.role !== "admin" || !teamDraft) return;
    setError("");
    if (!teamDraft.full_name.trim()) {
      setError("Informe o nome completo do usuário.");
      return;
    }
    if (!teamDraft.user_id) {
      if (!teamDraft.email.trim()) {
        setError("Informe o e-mail do usuário.");
        return;
      }
      if (teamDraft.temporary_password.length < 12) {
        setError("A senha temporária deve ter pelo menos 12 caracteres.");
        return;
      }
      if (teamDraft.temporary_password !== teamDraft.confirm_password) {
        setError("As senhas temporárias não são iguais.");
        return;
      }
    }

    setTeamSaving(true);
    if (teamDraft.user_id) {
      const { error: configureError } = await supabase.rpc("configure_team_member", {
        p_user_id: teamDraft.user_id,
        p_full_name: teamDraft.full_name.trim(),
        p_role: teamDraft.role,
        p_module_permissions: teamDraft.modules,
        p_data_permissions: teamDraft.dataPermissions,
      });
      if (configureError) {
        setError(`Não foi possível salvar as permissões: ${configureError.message}`);
        setTeamSaving(false);
        return;
      }
    } else {
      const { data: createData, error: createError } = await supabase.functions.invoke("create-team-user", {
        body: {
          email: teamDraft.email.trim(),
          full_name: teamDraft.full_name.trim(),
          temporary_password: teamDraft.temporary_password,
          role: teamDraft.role,
          module_permissions: teamDraft.modules,
          data_permissions: teamDraft.dataPermissions,
        },
      });
      if (createError) {
        const responseError = createData?.error;
        setError(`Não foi possível criar o usuário: ${typeof responseError === "string" ? responseError : createError.message}`);
        setTeamSaving(false);
        return;
      }
    }
    setTeamDraft(null);
    await loadData();
    setTeamSaving(false);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !modal) return;
    const values = new FormData(event.currentTarget);
    const customerType = values.get("customer_type") === "company" ? "company" : "individual";
    const taxId = normalizeTaxId(String(values.get("tax_id") ?? ""), customerType);
    if (modal === "customer" && customerType === "company" && !isValidCnpj(taxId)) {
      setError("Informe um CNPJ válido para cadastrar a pessoa jurídica.");
      return;
    }
    if (modal === "customer" && customerType === "individual" && taxId && !isValidCpf(taxId)) {
      setError("Confira o CPF informado.");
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
      const invalidCode = productFiscalCodes.find(([, code, pattern]) => code !== null && !pattern.test(code));
      if (invalidCode) {
        setError(`${invalidCode[0]} deve conter somente números e ter o tamanho indicado.`);
        return;
      }
    }
    setSaving(true);
    const result = modal === "customer"
      ? await supabase.from("customers").insert({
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
        })
      : modal === "product"
      ? await supabase.from("products").insert({
          name: String(values.get("name") ?? "").trim(),
          sku: String(values.get("sku") ?? "").trim(),
          category: String(values.get("category") ?? "").trim(),
          stock: Number(values.get("stock")),
          min_stock: Number(values.get("min_stock")),
          sale_price: Number(values.get("sale_price")),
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
        })
      : await supabase.from("services").insert({
          name: String(values.get("name") ?? "").trim(),
          price: Number(values.get("price")),
        });
    if (result.error) {
      setError(`Não foi possível salvar: ${result.error.message}`);
    } else {
      setModal(null);
      await loadData();
    }
    setSaving(false);
  }

  if (!sessionReady) return <div className="loading-screen">Verificando seu acesso…</div>;

  if (!supabase) {
    return (
      <main className="setup-screen">
        <div className="setup-card">
          <div className="brand-mark">P</div>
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
          <div className="brand-lockup"><div className="brand-mark">P</div><span>Placetech<span className="brand-light"> Gestão</span></span></div>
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
            <span className="login-help">Ainda não tem usuário? Cadastre-o em Authentication → Users no painel Supabase.</span>
          </form>
        </section>
      </main>
    );
  }

  if (currentProfile?.must_change_password) {
    return (
      <main className="setup-screen">
        <form className="setup-card login-form" onSubmit={handleInitialPasswordChange}>
          <div className="brand-mark">P</div>
          <span className="eyebrow">PRIMEIRO ACESSO</span>
          <h1>Crie uma nova senha</h1>
          <p>Por segurança, troque a senha temporária antes de acessar os módulos.</p>
          <label>Nova senha<input type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={passwordDraft.password} onChange={(event) => setPasswordDraft((current) => ({ ...current, password: event.target.value }))} /></label>
          <label>Confirme a nova senha<input type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={passwordDraft.confirmation} onChange={(event) => setPasswordDraft((current) => ({ ...current, confirmation: event.target.value }))} /></label>
          {error && <div className="alert error">{error}</div>}
          <button className="button primary wide" disabled={saving}>{saving ? "Atualizando…" : "Salvar nova senha"}</button>
        </form>
      </main>
    );
  }

  const pageIcon: Record<Page, string> = { "Visão geral": "home", Clientes: "people", Serviços: "service", Estoque: "box", Equipe: "team" };
  const pageDescription: Record<Page, string> = {
    "Visão geral": "Acompanhe os números e a rotina da sua loja.",
    Clientes: "Organize os contatos e o histórico de quem confia no seu trabalho.",
    Serviços: "Cadastre os serviços oferecidos e seus valores.",
    Estoque: "Tenha seus produtos e peças sempre sob controle.",
    Equipe: "Veja quem faz parte da sua operação.",
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup"><div className="brand-mark">P</div><span>Placetech<span className="brand-light"> Gestão</span></span></div>
        <div className="sidebar-label">MENU PRINCIPAL</div>
        <nav className="nav-list" aria-label="Menu principal">
          {availablePages.map((item) => (
            <button key={item} className={`nav-item ${page === item ? "active" : ""}`} onClick={() => { setPage(item); setQuery(""); }}>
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
            {(page === "Clientes" || page === "Serviços" || page === "Estoque") && canManageModule(moduleForPage[page]) && <button className="button primary" onClick={() => openModal(page === "Clientes" ? "customer" : page === "Estoque" ? "product" : "service")}><Icon name="plus" />{page === "Clientes" ? "Novo cliente" : page === "Estoque" ? "Novo produto" : "Novo serviço"}</button>}
            {page === "Equipe" && isAdmin && <button className="button primary" onClick={() => setTeamDraft(emptyTeamDraft())}><Icon name="plus" />Novo usuário</button>}
          </div>

          {error && <div className="alert error page-alert"><span>{error}</span><button onClick={() => void loadData()}>Tentar novamente</button></div>}
          {loading && <div className="loading-inline">Atualizando informações…</div>}
          {availablePages.length === 0 && <div className="panel empty-state"><h3>Nenhum módulo liberado</h3><p>Peça a um administrador para configurar seu acesso.</p></div>}

          {canAccessPage(page) && page === "Visão geral" && (
            <>
              <div className="welcome-strip"><div><span className="welcome-icon">✦</span><span><strong>Bom trabalho, {session.user.email?.split("@")[0]}!</strong><small>Veja um resumo da sua operação hoje.</small></span></div><span className="welcome-date">{new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" }).format(new Date())}</span></div>
              <div className="stats-grid">
                <StatCard label="Clientes cadastrados" value={customers.length} icon="people" tone="blue" detail="Base de clientes" />
                <StatCard label="Produtos no catálogo" value={products.length} icon="box" tone="purple" detail="Itens cadastrados" />
                <StatCard label="Itens com estoque baixo" value={lowStock.length} icon="box" tone="amber" detail={lowStock.length ? "Precisam de atenção" : "Tudo em dia"} />
                <StatCard label="Pessoas na equipe" value={team.length} icon="team" tone="green" detail="Acessos cadastrados" />
              </div>
              <div className="dashboard-grid">
                <section className="panel inventory-panel">
                  <div className="panel-heading"><div><h2>Atenção ao estoque</h2><p>Produtos no limite ou abaixo do mínimo</p></div>{canAccessPage("Estoque") && <button className="text-button" onClick={() => setPage("Estoque")}>Ver estoque <Icon name="arrow" /></button>}</div>
                  {lowStock.length === 0 ? <EmptyState title="Estoque em dia" detail="Quando algum produto atingir o mínimo, ele aparecerá aqui." /> : <div className="table-wrap"><table><thead><tr><th>PRODUTO</th><th>CATEGORIA</th><th>EM ESTOQUE</th><th>STATUS</th></tr></thead><tbody>{lowStock.slice(0, 5).map((product) => <tr key={product.id}><td><strong>{product.name}</strong><small className="cell-sub">{product.sku}</small></td><td>{product.category}</td><td>{product.stock} un.</td><td><span className="badge warning">Mínimo: {product.min_stock}</span></td></tr>)}</tbody></table></div>}
                </section>
                <section className="panel quick-panel">
                  <div className="panel-heading"><div><h2>Acesso rápido</h2><p>Cadastre o que você precisa</p></div></div>
                  {canManageModule("customers") && <button className="quick-action" onClick={() => { setPage("Clientes"); openModal("customer"); }}><span className="quick-icon blue-bg"><Icon name="people" /></span><span><strong>Novo cliente</strong><small>Adicione um contato à base</small></span><Icon name="arrow" /></button>}
                  {canManageModule("stock") && <button className="quick-action" onClick={() => { setPage("Estoque"); openModal("product"); }}><span className="quick-icon purple-bg"><Icon name="box" /></span><span><strong>Novo produto</strong><small>Cadastre uma peça ou acessório</small></span><Icon name="arrow" /></button>}
                  <div className="tip-card"><span>✦</span><p><strong>Dica para começar</strong><br />Cadastre seus produtos e clientes para acompanhar a operação por aqui.</p></div>
                </section>
              </div>
            </>
          )}

          {canAccessPage(page) && page === "Clientes" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Todos os clientes <span className="heading-count">{customers.length}</span></h2><p>Pesquise e mantenha os contatos da sua loja atualizados.</p></div><SearchBox value={query} onChange={setQuery} placeholder="Buscar cliente..." /></div>
            {filteredCustomers.length === 0 ? <EmptyState title={query ? "Nenhum cliente encontrado" : "Sua lista de clientes está vazia"} detail={query ? "Tente buscar por outro nome, e-mail, telefone ou documento." : "Cadastre seu primeiro cliente para começar a organizar seus contatos."} action={!query && canManageModule("customers") ? <button className="button secondary" onClick={() => openModal("customer")}><Icon name="plus" /> Cadastrar cliente</button> : undefined} /> : <div className="table-wrap"><table><thead><tr><th>CLIENTE</th><th>CPF/CNPJ</th><th>TELEFONE</th><th>E-MAIL</th><th>CADASTRADO EM</th></tr></thead><tbody>{filteredCustomers.map((customer) => <tr key={customer.id}><td><div className="person-cell"><span className="person-avatar">{customer.name.charAt(0).toUpperCase()}</span><span><strong>{customer.name}</strong><small className="cell-sub">{customer.customer_type === "company" ? customer.trade_name || "Pessoa jurídica" : "Pessoa física"}</small></span></div></td><td>{canViewCustomerSensitive ? customer.tax_id ? formatTaxId(customer.tax_id, customer.customer_type) : "—" : "Restrito"}</td><td>{canViewCustomerSensitive ? customer.phone || "—" : "Restrito"}</td><td>{canViewCustomerSensitive ? customer.email || "—" : "Restrito"}</td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(customer.created_at))}</td></tr>)}</tbody></table></div>}
          </section>}

          {canAccessPage(page) && page === "Serviços" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Serviços cadastrados <span className="heading-count">{services.length}</span></h2><p>Gerencie os serviços oferecidos e seus valores, sem controle de estoque.</p></div><SearchBox value={query} onChange={setQuery} placeholder="Buscar serviço..." /></div>
            {filteredServices.length === 0 ? <EmptyState title={query ? "Nenhum serviço encontrado" : "Nenhum serviço cadastrado"} detail={query ? "Tente buscar por outro nome." : "Cadastre os serviços oferecidos pela sua empresa."} action={!query && canManageModule("services") ? <button className="button secondary" onClick={() => openModal("service")}><Icon name="plus" /> Cadastrar serviço</button> : undefined} /> : <div className="table-wrap"><table><thead><tr><th>SERVIÇO</th><th>VALOR</th></tr></thead><tbody>{filteredServices.map((service) => <tr key={service.id}><td><strong>{service.name}</strong></td><td>{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(service.price)}</td></tr>)}</tbody></table></div>}
          </section>}

          {canAccessPage(page) && page === "Estoque" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Produtos e peças <span className="heading-count">{products.length}</span></h2><p>Acompanhe estoque, preços e classificação fiscal dos produtos.</p></div><SearchBox value={query} onChange={setQuery} placeholder="Buscar produto, SKU, GTIN ou NCM..." /></div>
            {filteredProducts.length === 0 ? <EmptyState title={query ? "Nenhum produto encontrado" : "Seu catálogo está vazio"} detail={query ? "Tente buscar por nome, categoria, SKU, GTIN ou NCM." : "Cadastre peças e acessórios para acompanhar os níveis de estoque."} action={!query && canManageModule("stock") ? <button className="button secondary" onClick={() => setModal("product")}><Icon name="plus" /> Cadastrar produto</button> : undefined} /> : <div className="table-wrap"><table><thead><tr><th>PRODUTO</th><th>CATEGORIA</th><th>SKU / GTIN</th><th>NCM / CEST</th><th>ESTOQUE</th>{canViewProductCost && <th>CUSTO</th>}<th>PREÇO DE VENDA</th></tr></thead><tbody>{filteredProducts.map((product) => <tr key={product.id}><td><strong>{product.name}</strong>{(product.brand || product.model) && <small className="cell-sub">{[product.brand, product.model].filter(Boolean).join(" · ")}</small>}</td><td>{product.category}</td><td><span className="sku">{product.sku}</span>{product.barcode && <small className="cell-sub">{product.barcode}</small>}</td><td>{product.ncm || "—"}{product.cest && <small className="cell-sub">{product.cest}</small>}</td><td><span className={product.stock <= product.min_stock ? "stock-low" : ""}>{product.stock} {product.unit}</span>{product.stock <= product.min_stock && <small className="cell-sub">Mínimo: {product.min_stock}</small>}</td>{canViewProductCost && <td>{product.cost_price === null ? "—" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(product.cost_price)}</td>}<td>{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(product.sale_price)}</td></tr>)}</tbody></table></div>}
          </section>}

          {canAccessPage(page) && page === "Equipe" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Equipe <span className="heading-count">{team.length}</span></h2><p>{isAdmin ? "Convide usuários e defina os módulos e dados que cada um pode acessar." : "Usuários com acesso ao sistema da sua loja."}</p></div></div>
            {team.length === 0 ? <EmptyState title="Nenhum perfil encontrado" detail="Não há perfis disponíveis para exibir." action={isAdmin ? <button className="button secondary" onClick={() => setTeamDraft(emptyTeamDraft())}><Icon name="plus" /> Novo usuário</button> : undefined} /> : <div className="table-wrap"><table><thead><tr><th>PESSOA</th>{isAdmin && <th>E-MAIL</th>}<th>FUNÇÃO</th><th>DESDE</th>{isAdmin && <th>PERMISSÕES</th>}</tr></thead><tbody>{team.map((member) => <tr key={member.id}><td><div className="person-cell"><span className="person-avatar">{member.full_name.charAt(0).toUpperCase()}</span><strong>{member.full_name}</strong></div></td>{isAdmin && <td>{member.email || "—"}</td>}<td><span className="badge neutral">{roleName(member.role)}</span></td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(member.created_at))}</td>{isAdmin && <td><button className="text-button" onClick={() => void openTeamPermissions(member)}>Gerenciar acesso</button></td>}</tr>)}</tbody></table></div>}
          </section>}
        </section>
      </main>

      {modal && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}><form className={`modal-card ${modal === "customer" ? "customer-modal" : modal === "product" ? "product-modal" : ""}`} onSubmit={handleSave}>
        <div className="modal-heading"><div><span className="eyebrow">CADASTRO</span><h2>{modal === "customer" ? "Novo cliente" : modal === "product" ? "Novo produto" : "Novo serviço"}</h2></div><button type="button" className="icon-button" aria-label="Fechar" onClick={() => setModal(null)}><Icon name="close" /></button></div>
        {modal === "customer" ? <>
          <input type="hidden" name="customer_type" value={customerDraft.customer_type} />
          <div className="customer-type-switch" role="group" aria-label="Tipo de pessoa">
            <button type="button" className={customerDraft.customer_type === "individual" ? "selected" : ""} aria-pressed={customerDraft.customer_type === "individual"} onClick={() => updateCustomerType("individual")}>Pessoa física</button>
            <button type="button" className={customerDraft.customer_type === "company" ? "selected" : ""} aria-pressed={customerDraft.customer_type === "company"} onClick={() => updateCustomerType("company")}>Pessoa jurídica</button>
          </div>
          <section className="form-section">
            <div className="form-section-heading"><h3>Identificação fiscal</h3><span>Dados para cadastro e emissão de nota</span></div>
            <div className="customer-grid">
              <label>{customerDraft.customer_type === "company" ? "CNPJ" : "CPF"} <span className="optional">{customerDraft.customer_type === "company" ? "(obrigatório)" : "(opcional)"}</span>
                <input
                  name="tax_id"
                  value={customerDraft.tax_id}
                  onChange={(event) => updateCustomerField("tax_id", event.target.value)}
                  inputMode={customerDraft.customer_type === "company" ? "text" : "numeric"}
                  autoComplete="off"
                  maxLength={customerDraft.customer_type === "company" ? 18 : 14}
                  required={customerDraft.customer_type === "company"}
                  placeholder={customerDraft.customer_type === "company" ? "00.000.000/0000-00" : "000.000.000-00"}
                />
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
              <label>CEP<input name="postal_code" value={customerDraft.postal_code} onChange={(event) => updateCustomerField("postal_code", event.target.value)} inputMode="numeric" maxLength={9} placeholder="00000-000" autoComplete="postal-code" /></label>
              <label>Estado (UF)<input name="state" value={customerDraft.state} onChange={(event) => updateCustomerField("state", event.target.value.toUpperCase().slice(0, 2))} maxLength={2} placeholder="SP" autoComplete="address-level1" /></label>
              <label className="span-2">Logradouro<input name="street" value={customerDraft.street} onChange={(event) => updateCustomerField("street", event.target.value)} maxLength={160} placeholder="Rua, avenida..." autoComplete="street-address" /></label>
              <label>Número<input name="number" value={customerDraft.number} onChange={(event) => updateCustomerField("number", event.target.value)} maxLength={20} placeholder="123" /></label>
              <label>Complemento <span className="optional">(opcional)</span><input name="complement" value={customerDraft.complement} onChange={(event) => updateCustomerField("complement", event.target.value)} maxLength={100} placeholder="Sala, conjunto..." /></label>
              <label>Bairro<input name="neighborhood" value={customerDraft.neighborhood} onChange={(event) => updateCustomerField("neighborhood", event.target.value)} maxLength={100} placeholder="Bairro" autoComplete="address-level3" /></label>
              <label>Cidade<input name="city" value={customerDraft.city} onChange={(event) => updateCustomerField("city", event.target.value)} maxLength={100} placeholder="Cidade" autoComplete="address-level2" /></label>
              <label>Código IBGE do município <span className="optional">(opcional)</span><input name="ibge_code" value={customerDraft.ibge_code} onChange={(event) => updateCustomerField("ibge_code", event.target.value)} inputMode="numeric" maxLength={7} placeholder="Código do município" /></label>
            </div>
          </section>
          <p className="fiscal-note">Revise os dados antes de emitir: exigências fiscais variam conforme a operação, a UF, o município e o emissor de notas.</p>
        </> : modal === "product" ? <>
          <section className="form-section">
            <div className="form-section-heading"><h3>Identificação do produto</h3><span>Dados comerciais e de rastreio</span></div>
            <div className="customer-grid">
              <label className="span-2">Nome do produto<input name="name" required maxLength={120} placeholder="Ex.: Película para iPhone 15" /></label>
              <label>SKU<input name="sku" required maxLength={40} placeholder="PEL-IP15" /></label>
              <label>Categoria<input name="category" required maxLength={60} placeholder="Acessórios" /></label>
              <label>GTIN / EAN <span className="optional">(opcional)</span><input name="barcode" inputMode="numeric" maxLength={14} pattern="([0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})" title="Use um GTIN de 8, 12, 13 ou 14 dígitos." placeholder="Código de barras" /></label>
              <label>Marca <span className="optional">(opcional)</span><input name="brand" maxLength={80} placeholder="Marca do produto" /></label>
              <label>Modelo <span className="optional">(opcional)</span><input name="model" maxLength={80} placeholder="Modelo ou referência" /></label>
            </div>
          </section>
          <section className="form-section">
            <div className="form-section-heading"><h3>Estoque e comercial</h3><span>Unidades e valores do produto</span></div>
            <div className="customer-grid">
              <label>Quantidade em estoque<input name="stock" type="number" required min="0" step="1" defaultValue="0" /></label>
              <label>Estoque mínimo<input name="min_stock" type="number" required min="0" step="1" defaultValue="2" /></label>
              <label>Unidade de venda<input name="unit" required maxLength={6} defaultValue="UN" placeholder="UN" /></label>
              <label>Unidade tributável<input name="tax_unit" required maxLength={6} defaultValue="UN" placeholder="UN" /></label>
              <label>Conversão para unidade tributável<input name="tax_conversion_factor" type="number" required min="0.000001" step="0.000001" defaultValue="1" /></label>
              <label>Custo de aquisição (R$)<input name="cost_price" type="number" required min="0" step="0.01" defaultValue="0" /></label>
              <label>Preço de venda (R$)<input name="sale_price" type="number" required min="0" step="0.01" placeholder="0,00" /></label>
            </div>
          </section>
          <section className="form-section">
            <div className="form-section-heading"><h3>Classificação fiscal atual</h3><span>Preencha conforme orientação contábil</span></div>
            <div className="customer-grid">
              <label>NCM <span className="optional">(8 dígitos)</span><input name="ncm" inputMode="numeric" maxLength={8} pattern="[0-9]{8}" title="O NCM deve conter 8 dígitos numéricos." placeholder="00000000" /></label>
              <label>CEST <span className="optional">(7 dígitos, se aplicável)</span><input name="cest" inputMode="numeric" maxLength={7} pattern="[0-9]{7}" title="O CEST deve conter 7 dígitos numéricos." placeholder="0000000" /></label>
              <label>Origem da mercadoria
                <select name="icms_origin" defaultValue="">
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
              <label>CST do ICMS <span className="optional">(2 dígitos)</span><input name="icms_cst" inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do ICMS deve conter 2 dígitos." placeholder="00" /></label>
              <label>CSOSN <span className="optional">(3 dígitos, Simples Nacional)</span><input name="icms_csosn" inputMode="numeric" maxLength={3} pattern="[0-9]{3}" title="O CSOSN deve conter 3 dígitos." placeholder="102" /></label>
              <label>CST do IPI <span className="optional">(2 dígitos)</span><input name="ipi_cst" inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do IPI deve conter 2 dígitos." placeholder="50" /></label>
              <label>CST do PIS <span className="optional">(2 dígitos)</span><input name="pis_cst" inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do PIS deve conter 2 dígitos." placeholder="01" /></label>
              <label>CST do COFINS <span className="optional">(2 dígitos)</span><input name="cofins_cst" inputMode="numeric" maxLength={2} pattern="[0-9]{2}" title="O CST do COFINS deve conter 2 dígitos." placeholder="01" /></label>
            </div>
          </section>
          <section className="form-section">
            <div className="form-section-heading"><h3>Reforma Tributária — IBS e CBS</h3><span>Classificação, sem alíquotas predefinidas</span></div>
            <div className="customer-grid">
              <label>CST do IBS/CBS <span className="optional">(3 dígitos)</span><input name="ibs_cbs_cst" inputMode="numeric" maxLength={3} pattern="[0-9]{3}" title="O CST do IBS/CBS deve conter 3 dígitos." placeholder="000" /></label>
              <label>cClassTrib <span className="optional">(6 dígitos)</span><input name="cclasstrib" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" title="O cClassTrib deve conter 6 dígitos." placeholder="000000" /></label>
            </div>
            <span className="field-hint">Confira a tabela oficial vigente de <a href="https://dfe-portal.svrs.rs.gov.br/Cff/ClassificacaoTributaria" target="_blank" rel="noreferrer">CST e classificação tributária</a> antes de preencher.</span>
          </section>
          <p className="fiscal-note">Os códigos do produto não definem sozinhos a tributação: CFOP, alíquotas, cálculos e regras dependem do regime da empresa, UF, operação e modelo de documento. Este cadastro não emite nem transmite NF-e/NFC-e à SEFAZ; revise os dados com a contabilidade.</p>
        </> : <>
          <label>Nome do serviço<input name="name" required maxLength={120} placeholder="Ex.: Troca de tela" /></label>
          <label>Valor (R$)<input name="price" type="number" required min="0" step="0.01" placeholder="0,00" /></label>
        </>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions"><button type="button" className="button secondary" onClick={() => setModal(null)}>Cancelar</button><button className="button primary" disabled={saving || (modal === "customer" && cnpjLookup.status === "loading")}>{saving ? "Salvando…" : cnpjLookup.status === "loading" && modal === "customer" ? "Consultando CNPJ…" : "Salvar cadastro"}</button></div>
      </form></div>}
      {teamDraft && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !teamSaving) setTeamDraft(null); }}><form className="modal-card team-modal" onSubmit={handleSaveTeamMember}>
        <div className="modal-heading"><div><span className="eyebrow">EQUIPE</span><h2>{teamDraft.user_id ? "Permissões do usuário" : "Novo usuário"}</h2></div><button type="button" className="icon-button" aria-label="Fechar" disabled={teamSaving} onClick={() => setTeamDraft(null)}><Icon name="close" /></button></div>
        <div className="customer-grid">
          <label className="span-2">Nome completo<input required maxLength={120} value={teamDraft.full_name} onChange={(event) => setTeamDraft((current) => current ? { ...current, full_name: event.target.value } : current)} /></label>
          {teamDraft.user_id ? <label className="span-2">E-mail<input readOnly value={team.find((member) => member.id === teamDraft.user_id)?.email ?? ""} /></label> : <>
            <label className="span-2">E-mail de acesso<input required type="email" autoComplete="off" maxLength={254} value={teamDraft.email} onChange={(event) => setTeamDraft((current) => current ? { ...current, email: event.target.value } : current)} placeholder="usuario@empresa.com" /></label>
            <label>Senha temporária <span className="optional">(mínimo 12 caracteres)</span><input required type="password" autoComplete="new-password" minLength={12} maxLength={128} value={teamDraft.temporary_password} onChange={(event) => setTeamDraft((current) => current ? { ...current, temporary_password: event.target.value } : current)} /></label>
            <label>Confirmar senha temporária<input required type="password" autoComplete="new-password" minLength={12} maxLength={128} value={teamDraft.confirm_password} onChange={(event) => setTeamDraft((current) => current ? { ...current, confirm_password: event.target.value } : current)} /></label>
          </>}
          <label className="span-2">Função
            <select value={teamDraft.role} onChange={(event) => setTeamDraft((current) => current ? { ...current, role: event.target.value } : current)}>
              <option value="staff">Equipe</option>
              <option value="sales">Vendas</option>
              <option value="technician">Técnico</option>
              <option value="manager">Gerente</option>
              <option value="admin">Administrador — acesso total</option>
            </select>
          </label>
        </div>
        <section className="form-section">
          <div className="form-section-heading"><h3>Acesso aos módulos</h3><span>Desmarcado significa sem acesso</span></div>
          <div className="permission-list">
            {moduleOptions.map(({ key, label }) => {
              const access = teamDraft.modules[key];
              return <div className="permission-row" key={key}>
                <label className="permission-checkbox"><input type="checkbox" checked={access !== "none"} onChange={(event) => updateTeamModule(key, event.target.checked, access)} /><span>{label}</span></label>
                <select aria-label={`Permissão em ${label}`} value={access === "manage" ? "manage" : "read"} disabled={access === "none"} onChange={(event) => updateTeamModuleLevel(key, event.target.value as AccessLevel)}>
                  <option value="read">Somente visualizar</option>
                  <option value="manage">Cadastrar e editar</option>
                </select>
              </div>;
            })}
          </div>
        </section>
        <section className="form-section">
          <div className="form-section-heading"><h3>Dados restritos</h3><span>Marque apenas se o usuário puder ver</span></div>
          <label className="permission-checkbox"><input type="checkbox" checked={teamDraft.dataPermissions.customer_sensitive} onChange={(event) => updateTeamDataPermission("customer_sensitive", event.target.checked)} /><span>Dados pessoais de clientes (CPF/CNPJ, telefone e e-mail)</span></label>
          <label className="permission-checkbox"><input type="checkbox" checked={teamDraft.dataPermissions.product_cost} onChange={(event) => updateTeamDataPermission("product_cost", event.target.checked)} /><span>Custo de aquisição dos produtos</span></label>
        </section>
        {!teamDraft.user_id && <p className="fiscal-note">A senha temporária deve ser entregue ao usuário por canal seguro. Ele será obrigado a alterá-la no primeiro acesso.</p>}
        {teamDraft.role === "admin" && <p className="fiscal-note">Administradores sempre têm acesso a todos os módulos e dados restritos.</p>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions"><button type="button" className="button secondary" disabled={teamSaving} onClick={() => setTeamDraft(null)}>Cancelar</button><button className="button primary" disabled={teamSaving}>{teamSaving ? "Salvando…" : "Salvar usuário"}</button></div>
      </form></div>}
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
  const names: Record<string, string> = { admin: "Administrador", manager: "Gerente", technician: "Técnico", sales: "Vendas", staff: "Equipe" };
  return names[role] ?? role;
}

export default App;
