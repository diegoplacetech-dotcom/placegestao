import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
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

type Page = "Visão geral" | "Clientes" | "Estoque" | "Equipe";
type Customer = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  created_at: string;
};
type Product = {
  id: string;
  name: string;
  sku: string;
  category: string;
  stock: number;
  min_stock: number;
  sale_price: number;
};
type Profile = {
  id: string;
  full_name: string;
  role: string;
  created_at: string;
};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const supabase: SupabaseClient | null =
  supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
const pages: Page[] = ["Visão geral", "Clientes", "Estoque", "Equipe"];

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    home: "M3 10.5 12 3l9 7.5M5 9v11h14V9M9 20v-6h6v6",
    people: "M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m6-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm6-7.9a4 4 0 0 1 0 7.8M20 21v-2a4 4 0 0 0-3-3.87",
    box: "m12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8m-9 5v9",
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
  const [team, setTeam] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState<"customer" | "product" | null>(null);
  const [saving, setSaving] = useState(false);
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
    const [customerResult, productResult, teamResult] = await Promise.all([
      supabase.from("customers").select("id,name,phone,email,created_at").order("created_at", { ascending: false }),
      supabase.from("products").select("id,name,sku,category,stock,min_stock,sale_price").order("name"),
      supabase.from("profiles").select("id,full_name,role,created_at").order("created_at"),
    ]);
    const issue = customerResult.error ?? productResult.error ?? teamResult.error;
    if (issue) {
      setError(`Falha ao carregar os dados: ${issue.message}. Confira se a migração do Supabase foi aplicada.`);
    } else {
      setCustomers(customerResult.data ?? []);
      setProducts(productResult.data ?? []);
      setTeam(teamResult.data ?? []);
    }
    setLoading(false);
  }, [session]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredCustomers = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("pt-BR");
    if (!value) return customers;
    return customers.filter((customer) =>
      [customer.name, customer.phone, customer.email ?? ""].some((field) => field.toLocaleLowerCase("pt-BR").includes(value)),
    );
  }, [customers, query]);
  const filteredProducts = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("pt-BR");
    if (!value) return products;
    return products.filter((product) =>
      [product.name, product.sku, product.category].some((field) => field.toLocaleLowerCase("pt-BR").includes(value)),
    );
  }, [products, query]);
  const lowStock = products.filter((product) => product.stock <= product.min_stock);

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
    if (!supabase || !modal) return;
    setSaving(true);
    setError("");
    const values = new FormData(event.currentTarget);
    const result = modal === "customer"
      ? await supabase.from("customers").insert({
          name: String(values.get("name")).trim(),
          phone: String(values.get("phone")).trim(),
          email: String(values.get("email")).trim() || null,
        })
      : await supabase.from("products").insert({
          name: String(values.get("name")).trim(),
          sku: String(values.get("sku")).trim(),
          category: String(values.get("category")).trim(),
          stock: Number(values.get("stock")),
          min_stock: Number(values.get("min_stock")),
          sale_price: Number(values.get("sale_price")),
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

  const pageIcon: Record<Page, string> = { "Visão geral": "home", Clientes: "people", Estoque: "box", Equipe: "team" };
  const pageDescription: Record<Page, string> = {
    "Visão geral": "Acompanhe os números e a rotina da sua loja.",
    Clientes: "Organize os contatos e o histórico de quem confia no seu trabalho.",
    Estoque: "Tenha seus produtos e peças sempre sob controle.",
    Equipe: "Veja quem faz parte da sua operação.",
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup"><div className="brand-mark">P</div><span>Placetech<span className="brand-light"> Gestão</span></span></div>
        <div className="sidebar-label">MENU PRINCIPAL</div>
        <nav className="nav-list" aria-label="Menu principal">
          {pages.map((item) => (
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
            {(page === "Clientes" || page === "Estoque") && <button className="button primary" onClick={() => setModal(page === "Clientes" ? "customer" : "product")}><Icon name="plus" />{page === "Clientes" ? "Novo cliente" : "Novo produto"}</button>}
          </div>

          {error && <div className="alert error page-alert"><span>{error}</span><button onClick={() => void loadData()}>Tentar novamente</button></div>}
          {loading && <div className="loading-inline">Atualizando informações…</div>}

          {page === "Visão geral" && (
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
                  <div className="panel-heading"><div><h2>Atenção ao estoque</h2><p>Produtos no limite ou abaixo do mínimo</p></div><button className="text-button" onClick={() => setPage("Estoque")}>Ver estoque <Icon name="arrow" /></button></div>
                  {lowStock.length === 0 ? <EmptyState title="Estoque em dia" detail="Quando algum produto atingir o mínimo, ele aparecerá aqui." /> : <div className="table-wrap"><table><thead><tr><th>PRODUTO</th><th>CATEGORIA</th><th>EM ESTOQUE</th><th>STATUS</th></tr></thead><tbody>{lowStock.slice(0, 5).map((product) => <tr key={product.id}><td><strong>{product.name}</strong><small className="cell-sub">{product.sku}</small></td><td>{product.category}</td><td>{product.stock} un.</td><td><span className="badge warning">Mínimo: {product.min_stock}</span></td></tr>)}</tbody></table></div>}
                </section>
                <section className="panel quick-panel">
                  <div className="panel-heading"><div><h2>Acesso rápido</h2><p>Cadastre o que você precisa</p></div></div>
                  <button className="quick-action" onClick={() => { setPage("Clientes"); setModal("customer"); }}><span className="quick-icon blue-bg"><Icon name="people" /></span><span><strong>Novo cliente</strong><small>Adicione um contato à base</small></span><Icon name="arrow" /></button>
                  <button className="quick-action" onClick={() => { setPage("Estoque"); setModal("product"); }}><span className="quick-icon purple-bg"><Icon name="box" /></span><span><strong>Novo produto</strong><small>Cadastre uma peça ou acessório</small></span><Icon name="arrow" /></button>
                  <div className="tip-card"><span>✦</span><p><strong>Dica para começar</strong><br />Cadastre seus produtos e clientes para acompanhar a operação por aqui.</p></div>
                </section>
              </div>
            </>
          )}

          {page === "Clientes" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Todos os clientes <span className="heading-count">{customers.length}</span></h2><p>Pesquise e mantenha os contatos da sua loja atualizados.</p></div><SearchBox value={query} onChange={setQuery} placeholder="Buscar cliente..." /></div>
            {filteredCustomers.length === 0 ? <EmptyState title={query ? "Nenhum cliente encontrado" : "Sua lista de clientes está vazia"} detail={query ? "Tente buscar por outro nome, e-mail ou telefone." : "Cadastre seu primeiro cliente para começar a organizar seus contatos."} action={!query ? <button className="button secondary" onClick={() => setModal("customer")}><Icon name="plus" /> Cadastrar cliente</button> : undefined} /> : <div className="table-wrap"><table><thead><tr><th>NOME</th><th>TELEFONE</th><th>E-MAIL</th><th>CADASTRADO EM</th></tr></thead><tbody>{filteredCustomers.map((customer) => <tr key={customer.id}><td><div className="person-cell"><span className="person-avatar">{customer.name.charAt(0).toUpperCase()}</span><strong>{customer.name}</strong></div></td><td>{customer.phone}</td><td>{customer.email || "—"}</td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(customer.created_at))}</td></tr>)}</tbody></table></div>}
          </section>}

          {page === "Estoque" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Produtos e peças <span className="heading-count">{products.length}</span></h2><p>Acompanhe disponibilidade, categoria e preço de venda.</p></div><SearchBox value={query} onChange={setQuery} placeholder="Buscar produto ou SKU..." /></div>
            {filteredProducts.length === 0 ? <EmptyState title={query ? "Nenhum produto encontrado" : "Seu catálogo está vazio"} detail={query ? "Tente buscar por outro nome, categoria ou SKU." : "Cadastre peças e acessórios para acompanhar os níveis de estoque."} action={!query ? <button className="button secondary" onClick={() => setModal("product")}><Icon name="plus" /> Cadastrar produto</button> : undefined} /> : <div className="table-wrap"><table><thead><tr><th>PRODUTO</th><th>CATEGORIA</th><th>SKU</th><th>ESTOQUE</th><th>PREÇO DE VENDA</th></tr></thead><tbody>{filteredProducts.map((product) => <tr key={product.id}><td><strong>{product.name}</strong></td><td>{product.category}</td><td><span className="sku">{product.sku}</span></td><td><span className={product.stock <= product.min_stock ? "stock-low" : ""}>{product.stock} un.</span>{product.stock <= product.min_stock && <small className="cell-sub">Mínimo: {product.min_stock}</small>}</td><td>{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(product.sale_price)}</td></tr>)}</tbody></table></div>}
          </section>}

          {page === "Equipe" && <section className="panel data-panel">
            <div className="panel-heading"><div><h2>Equipe <span className="heading-count">{team.length}</span></h2><p>Usuários com acesso ao sistema da sua loja.</p></div></div>
            {team.length === 0 ? <EmptyState title="Nenhum perfil encontrado" detail="Crie um usuário em Authentication → Users no Supabase. O perfil será criado automaticamente quando a migração estiver ativa." /> : <div className="table-wrap"><table><thead><tr><th>PESSOA</th><th>FUNÇÃO</th><th>DESDE</th></tr></thead><tbody>{team.map((member) => <tr key={member.id}><td><div className="person-cell"><span className="person-avatar">{member.full_name.charAt(0).toUpperCase()}</span><strong>{member.full_name}</strong></div></td><td><span className="badge neutral">{roleName(member.role)}</span></td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(member.created_at))}</td></tr>)}</tbody></table></div>}
          </section>}
        </section>
      </main>

      {modal && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}><form className="modal-card" onSubmit={handleSave}>
        <div className="modal-heading"><div><span className="eyebrow">CADASTRO</span><h2>{modal === "customer" ? "Novo cliente" : "Novo produto"}</h2></div><button type="button" className="icon-button" aria-label="Fechar" onClick={() => setModal(null)}><Icon name="close" /></button></div>
        {modal === "customer" ? <>
          <label>Nome completo<input name="name" required maxLength={120} placeholder="Ex.: Ana Oliveira" /></label>
          <label>Telefone<input name="phone" required maxLength={30} placeholder="(11) 99999-9999" /></label>
          <label>E-mail <span className="optional">(opcional)</span><input name="email" type="email" maxLength={254} placeholder="ana@email.com" /></label>
        </> : <>
          <label>Nome do produto<input name="name" required maxLength={120} placeholder="Ex.: Película iPhone 15" /></label>
          <div className="form-row"><label>SKU<input name="sku" required maxLength={40} placeholder="PEL-IP15" /></label><label>Categoria<input name="category" required maxLength={60} placeholder="Acessórios" /></label></div>
          <div className="form-row"><label>Quantidade<input name="stock" type="number" required min="0" step="1" defaultValue="0" /></label><label>Estoque mínimo<input name="min_stock" type="number" required min="0" step="1" defaultValue="2" /></label></div>
          <label>Preço de venda (R$)<input name="sale_price" type="number" required min="0" step="0.01" placeholder="0,00" /></label>
        </>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions"><button type="button" className="button secondary" onClick={() => setModal(null)}>Cancelar</button><button className="button primary" disabled={saving}>{saving ? "Salvando…" : "Salvar cadastro"}</button></div>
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
