'use strict';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const price = (n) => Number(n).toLocaleString('en-US') + ' ج.م';
const num = (n) => Number(n).toLocaleString('en-US');
const dt = (iso) => {
  try { return new Date(iso).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  catch { return iso; }
};

const FLASH = {
  login: 'تم تسجيل الدخول. وصل إشعار على إيميل المعرض.',
  signup: 'تم إنشاء الحساب. أهلاً بيك.',
  request: 'طلبك وصل لفريق المعرض، وهنرد عليك هنا.',
  car_added: 'العربية اتضافت للمعرض.',
  car_deleted: 'العربية اتشالت من المعرض.',
  reply: 'الرد اتبعت.',
  closed: 'الطلب اتقفل.',
  opened: 'الطلب رجع مفتوح.',
  logout: 'خرجت من الحساب.'
};

function layout({ title, user, body, active = '', csrf = '', flash = '', wide = false }) {
  const navLink = (href, label, key) =>
    `<a class="nav-link${active === key ? ' is-active' : ''}" href="${href}">${label}</a>`;
  const account = user
    ? `<div class="nav-user">
         <span class="avatar">${esc((user.name || '؟').trim().charAt(0))}</span>
         <span class="nav-user-name">${esc(user.name)}</span>
         <form method="post" action="/logout" class="inline-form">
           <input type="hidden" name="_csrf" value="${esc(csrf)}">
           <button class="btn btn-ghost btn-sm" type="submit">خروج</button>
         </form>
       </div>`
    : `<div class="nav-user">
         <a class="btn btn-ghost btn-sm" href="/login">دخول</a>
         <a class="btn btn-sm" href="/register">حساب جديد</a>
       </div>`;

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · أوتو ستار</title>
<link rel="stylesheet" href="/fonts/cairo-local.css">
<link rel="stylesheet" href="/styles.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
</head>
<body>
<header class="site-header">
  <div class="container header-inner">
    <a class="brand" href="/">
      <span class="brand-mark">${'&#9733;'}</span>
      <span class="brand-text">أوتو ستار<small>معرض سيارات</small></span>
    </a>
    <nav class="nav">
      ${navLink('/', 'المعرض', 'home')}
      ${navLink('/requests/new', 'اطلب عربية', 'request')}
      ${user ? navLink('/account/requests', 'طلباتي', 'mine') : ''}
      ${user ? navLink('/chat', 'شات العملاء', 'chat') : ''}
      ${user && user.role === 'admin' ? navLink('/admin', 'لوحة الإدارة', 'admin') : ''}
    </nav>
    ${account}
  </div>
</header>
${flash ? `<div class="container"><div class="flash">${esc(flash)}</div></div>` : ''}
<main class="${wide ? 'container container-wide' : 'container'}">
${body}
</main>
<footer class="site-footer">
  <div class="container footer-inner">
    <span>© ${new Date().getFullYear()} أوتو ستار — معرض سيارات تجريبي</span>
    <span class="muted">الصور توضيحية من ويكيميديا كومنز</span>
  </div>
</footer>
<script src="/app.js" defer></script>
</body>
</html>`;
}

function carCard(car) {
  return `<article class="car-card">
    <a class="car-media" href="/cars/${car.id}">
      <img src="/cars/${esc(car.image)}" alt="${esc(car.brand + ' ' + car.model)}" loading="lazy">
      <span class="tag ${car.status === 'sold' ? 'tag-sold' : ''}">${car.status === 'sold' ? 'اتباعت' : esc(car.type)}</span>
    </a>
    <div class="car-body">
      <h3 class="car-title"><a href="/cars/${car.id}">${esc(car.brand)} ${esc(car.model)}</a></h3>
      <p class="car-meta">${car.year} · ${num(car.km)} كم · ${esc(car.transmission)} · ${esc(car.fuel)}</p>
      <div class="car-foot">
        <span class="price">${price(car.price)}</span>
        <a class="btn btn-ghost btn-sm" href="/cars/${car.id}">التفاصيل</a>
      </div>
    </div>
  </article>`;
}

function home({ cars, f, brands, types, stats }) {
  const chipQuery = (t) => new URLSearchParams(Object.entries({ q: f.q || '', brand: f.brand || '', type: t, max: f.max || '' }).filter(([, v]) => v !== '')).toString();
  const opts = (list, sel) => list.map((v) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');
  return `
<section class="hero">
  <div class="hero-glow"></div>
  <div class="hero-inner">
    <div class="hero-copy">
      <p class="eyebrow">معرض أوتو ستار · القاهرة</p>
      <h1>العربية اللي بتدور عليها<br><span class="gold">موجودة عندنا</span></h1>
      <p class="lead">اختار من العربيات المعروضة، أو ابعتلنا نوع العربية اللي بتدور عليها وفريقنا يجيبهالك في أسرع وقت.</p>
      <form class="searchbar" action="/" method="get" role="search">
        <input type="search" name="q" value="${esc(f.q)}" placeholder="ابحث بالموديل أو الماركة…" aria-label="بحث">
        <button class="btn" type="submit">ابحث</button>
      </form>
      <div class="hero-stats">
        <div><strong>${num(stats.cars)}</strong><span>عربية معروضة</span></div>
        <div><strong>${num(stats.requests)}</strong><span>طلب وصلنا</span></div>
        <div><strong>${num(stats.customers)}</strong><span>عميل مسجل</span></div>
      </div>
    </div>
    <div class="hero-visual">
      <img src="/cars/kia-sportage.jpg" alt="عربية معروضة">
      <div class="hero-badge">
        <span class="dot"></span>
        <div><strong>كيا سبورتاج 2023</strong><small>كسر زيرو · ٢٤,٠٠٠ كم</small></div>
      </div>
    </div>
  </div>
</section>

<section class="section">
  <div class="section-head">
    <h2>العربيات المعروضة</h2>
    <span class="muted">${num(cars.length)} نتيجة</span>
  </div>
  <form class="filters" method="get" action="/">
    <div class="filter-chips">
      <a class="chip${!f.type ? ' is-on' : ''}" href="/?${chipQuery('')}">الكل</a>
      ${types.map((t) => `<a class="chip${f.type === t ? ' is-on' : ''}" href="/?${chipQuery(t)}">${esc(t)}</a>`).join('')}
    </div>
    <div class="filter-row">
      <label>الماركة
        <select name="brand"><option value="">كل الماركات</option>${opts(brands, f.brand)}</select>
      </label>
      <label>النوع
        <select name="type"><option value="">كل الأنواع</option>${opts(types, f.type)}</select>
      </label>
      <label>أقصى سعر
        <input type="number" name="max" min="0" step="10000" value="${f.max ? esc(f.max) : ''}" placeholder="مثال 1500000">
      </label>
      <input type="hidden" name="q" value="${esc(f.q)}">
      <button class="btn btn-ghost" type="submit">تطبيق الفلتر</button>
      <a class="link-muted" href="/">مسح</a>
    </div>
  </form>
  ${cars.length ? `<div class="grid">${cars.map(carCard).join('')}</div>` : `<div class="empty"><h3>مفيش نتائج</h3><p>جرّب فلتر تاني، أو <a href="/requests/new">ابعتلنا نوع العربية اللي بتدور عليها</a> وإحنا نجيبها.</p></div>`}
</section>

<section class="cta-band">
  <div>
    <h2>بتدور على عربية مش موجودة؟</h2>
    <p>اكتبلنا الماركة والموديل والميزانية، وفريق المعرض يدور عليها وييجيبهالك.</p>
  </div>
  <a class="btn btn-lg" href="/requests/new">اطلب عربية دلوقتي</a>
</section>`;
}

function carDetail({ car, user }) {
  return `
<div class="crumbs"><a href="/">المعرض</a> <span>/</span> <span>${esc(car.brand)} ${esc(car.model)}</span></div>
<section class="detail">
  <div class="detail-media"><img src="/cars/${esc(car.image)}" alt="${esc(car.brand + ' ' + car.model)}"></div>
  <div class="detail-info">
    <span class="tag">${esc(car.type)}</span>
    <h1>${esc(car.brand)} ${esc(car.model)}</h1>
    <p class="detail-price">${price(car.price)}</p>
    <ul class="specs">
      <li><span>سنة الصنع</span><strong>${car.year}</strong></li>
      <li><span>العداد</span><strong>${num(car.km)} كم</strong></li>
      <li><span>الفتيس</span><strong>${esc(car.transmission)}</strong></li>
      <li><span>الوقود</span><strong>${esc(car.fuel)}</strong></li>
      <li><span>اللون</span><strong>${esc(car.color || '—')}</strong></li>
      <li><span>الحالة</span><strong>${car.status === 'sold' ? 'اتباعت' : 'متاحة'}</strong></li>
    </ul>
    <p class="detail-desc">${esc(car.description)}</p>
    <div class="detail-actions">
      <a class="btn btn-lg" href="/requests/new?car=${car.id}">استفسر عن العربية دي</a>
      <a class="btn btn-ghost" href="/">رجوع للمعرض</a>
    </div>
    ${!user ? `<p class="muted small">محتاج تسجل دخول قبل ما تبعت طلب. <a href="/login?next=/requests/new%3Fcar%3D${car.id}">دخول</a></p>` : ''}
  </div>
</section>`;
}

function authPage({ mode, error, next, csrf }) {
  const isLogin = mode === 'login';
  return `
<section class="auth-wrap">
  <div class="auth-card">
    <h1>${isLogin ? 'تسجيل الدخول' : 'حساب جديد'}</h1>
    <p class="muted">${isLogin ? 'ادخل بإيميلك وكلمة السر.' : 'سجّل مرة واحدة تقدر بعدها تتابع طلباتك.'}</p>
    ${error ? `<div class="alert">${esc(error)}</div>` : ''}
    <form method="post" action="${isLogin ? '/login' : '/register'}" class="form">
      <input type="hidden" name="_csrf" value="${esc(csrf)}">
      <input type="hidden" name="next" value="${esc(next || '')}">
      ${isLogin ? '' : `<label>الاسم الكامل<input name="name" required maxlength="80" autocomplete="name"></label>`}
      <label>الإيميل<input type="email" name="email" required maxlength="120" autocomplete="email"></label>
      ${isLogin ? '' : `<label>رقم الموبايل<input name="phone" maxlength="20" inputmode="tel" autocomplete="tel" placeholder="01xxxxxxxxx"></label>`}
      <label>كلمة السر<input type="password" name="password" required minlength="8" maxlength="200" autocomplete="${isLogin ? 'current-password' : 'new-password'}"></label>
      <button class="btn btn-lg" type="submit">${isLogin ? 'دخول' : 'إنشاء الحساب'}</button>
    </form>
    <p class="switch">${isLogin ? 'معندكش حساب؟ <a href="/register">سجّل دلوقتي</a>' : 'عندك حساب؟ <a href="/login">دخول</a>'}</p>
    ${isLogin ? `<p class="muted small">لو انت مدير المعرض، نفس الصفحة دي بتفتحلك لوحة الإدارة.</p>` : ''}
  </div>
</section>`;
}

function newRequest({ user, car, csrf }) {
  return `
<section class="narrow">
  <h1>اطلب عربية</h1>
  <p class="muted">اكتب نوع العربية اللي بتدور عليها، وفريق المعرض يرد عليك هنا في أقرب وقت.</p>
  <form method="post" action="/requests" class="form card-panel">
    <input type="hidden" name="_csrf" value="${esc(csrf)}">
    ${car ? `<input type="hidden" name="car_id" value="${car.id}">
      <div class="mini-car"><img src="/cars/${esc(car.image)}" alt=""><div><strong>${esc(car.brand)} ${esc(car.model)}</strong><small>${car.year} · ${price(car.price)}</small></div></div>` : ''}
    <label>بتدور على إيه؟<input name="subject" required maxlength="120" value="${car ? esc(car.brand + ' ' + car.model) : ''}" placeholder="مثال: كيا سبورتاج أو حاجة زيها"></label>
    <label>تفاصيل أكتر<textarea name="body" rows="5" required maxlength="2000" placeholder="الميزانية، سنة الصنع، الفتيس، أي مواصفات مهمة…"></textarea></label>
    <button class="btn btn-lg" type="submit">ابعت الطلب</button>
  </form>
</section>`;
}

function statusPill(s) {
  const map = { new: ['جديد', 'pill-new'], open: ['مفتوح', 'pill-open'], closed: ['مقفول', 'pill-closed'] };
  const [label, cls] = map[s] || ['—', ''];
  return `<span class="pill ${cls}">${label}</span>`;
}

function myRequests({ requests }) {
  return `
<section class="narrow">
  <div class="section-head"><h1>طلباتي</h1><a class="btn" href="/requests/new">طلب جديد</a></div>
  ${requests.length ? `<div class="list">${requests.map((r) => `
    <a class="list-row" href="/requests/${r.id}">
      <div><strong>${esc(r.subject)}</strong><small>${dt(r.created_at)} · ${r.msg_count} رسالة</small></div>
      ${statusPill(r.status)}
    </a>`).join('')}</div>`
    : `<div class="empty"><h3>مفيش طلبات لسه</h3><p>ابعت أول طلب وهنرد عليك هنا.</p><a class="btn" href="/requests/new">اطلب عربية</a></div>`}
</section>`;
}

function thread({ request, messages, viewer, isAdmin }) {
  const bubbles = messages.map((m) => {
    const mine = isAdmin ? m.sender_role === 'admin' : m.sender_role === 'customer';
    return `<div class="bubble ${mine ? 'bubble-mine' : 'bubble-theirs'}">
      <div class="bubble-head">${esc(m.sender_name)} · ${dt(m.created_at)}</div>
      <div class="bubble-body">${esc(m.body).replace(/\n/g, '<br>')}</div>
    </div>`;
  }).join('');
  return `
<section class="narrow">
  <div class="crumbs"><a href="${isAdmin ? '/admin/requests' : '/account/requests'}">${isAdmin ? 'طلبات العملاء' : 'طلباتي'}</a> <span>/</span> <span>#${request.id}</span></div>
  <div class="thread-head">
    <div><h1>${esc(request.subject)}</h1>
      <p class="muted small">${esc(request.customer_name)} · ${esc(request.customer_email)} · ${dt(request.created_at)} ${statusPill(request.status)}</p></div>
    ${isAdmin ? `<form method="post" action="/admin/requests/${request.id}/status" class="inline-form">
      <input type="hidden" name="_csrf" value="${esc(viewer.csrf)}">
      <input type="hidden" name="status" value="${request.status === 'closed' ? 'open' : 'closed'}">
      <button class="btn btn-ghost btn-sm" type="submit">${request.status === 'closed' ? 'إعادة فتح' : 'قفل الطلب'}</button>
    </form>` : ''}
  </div>
  <div class="thread">${bubbles || '<p class="muted">مفيش رسائل.</p>'}</div>
  ${request.status === 'closed' && !isAdmin ? '<p class="muted small">الطلب ده مقفول. تقدر تفتح طلب جديد.</p>' : `
  <form method="post" action="/requests/${request.id}/messages" class="composer">
    <input type="hidden" name="_csrf" value="${esc(viewer.csrf)}">
    <textarea name="body" rows="3" required maxlength="2000" placeholder="اكتب رسالتك…"></textarea>
    <button class="btn" type="submit">إرسال</button>
  </form>`}
</section>`;
}


function chatBubble(m, meId) {
  const mine = Number(m.user_id) === Number(meId);
  return `<div class="bubble ${mine ? 'bubble-mine' : 'bubble-theirs'}" data-id="${Number(m.id)}">
      <div class="bubble-head">${esc(m.sender_name)}${Number(m.is_admin) ? ' <span class="pill">المعرض</span>' : ''} · ${dt(m.created_at)}</div>
      <div class="bubble-body">${esc(m.body).replace(/\n/g, '<br>')}</div>
    </div>`;
}

function chatPage({ posts, viewer, isAdmin }) {
  return `
<section class="narrow">
  <h1>شات العملاء</h1>
  <p class="muted small">محادثة عامة بين العملاء المسجلين. الكل بيشوف الاسم والرسالة بس، مفيش إيميل ولا رقم. خليك محترم.</p>
  <div class="thread" id="chat-box" data-me="${Number(viewer.id)}" data-last="${posts.length ? Number(posts[posts.length - 1].id) : 0}">${posts.map((m) => chatBubble(m, viewer.id)).join('') || '<p class="muted" id="chat-empty">ابدأ المحادثة.</p>'}</div>
  <form method="post" action="/chat" class="composer" id="chat-form">
    <input type="hidden" name="_csrf" value="${esc(viewer.csrf)}">
    <textarea name="body" rows="2" required maxlength="500" placeholder="اكتب رسالتك…"></textarea>
    <button class="btn" type="submit">إرسال</button>
  </form>

</section>`;
}

function adminShell({ section, body, user, csrf }) {
  const tabs = [
    ['/admin', 'نظرة عامة', 'dash'],
    ['/admin/cars', 'العربيات', 'cars'],
    ['/admin/requests', 'طلبات العملاء', 'reqs'],
    ['/admin/users', 'العملاء', 'users'],
    ['/admin/logins', 'إشعارات الدخول', 'logins'],
    ['/admin/outbox', 'الإيميلات', 'mail']
  ];
  return `
<div class="admin">
  <aside class="admin-nav">
    ${tabs.map(([href, label, key]) => `<a class="${section === key ? 'is-on' : ''}" href="${href}">${label}</a>`).join('')}
  </aside>
  <div class="admin-main">${body}</div>
</div>`;
}

function adminDash({ stats, latestRequests, latestLogins, mailEnabled }) {
  return `
<div class="section-head"><h1>نظرة عامة</h1><span class="muted small">${mailEnabled ? 'إرسال الإيميل شغّال' : 'وضع تجريبي: الإيميلات بتتسجل وتتعرض هنا'}</span></div>
<div class="kpis">
  <div class="kpi"><span>عربيات معروضة</span><strong>${num(stats.cars)}</strong></div>
  <div class="kpi"><span>طلبات جديدة</span><strong>${num(stats.newRequests)}</strong></div>
  <div class="kpi"><span>عملاء مسجلين</span><strong>${num(stats.customers)}</strong></div>
  <div class="kpi"><span>دخول النهاردة</span><strong>${num(stats.loginsToday)}</strong></div>
</div>
<div class="two-col">
  <div class="card-panel">
    <div class="panel-head"><h2>آخر الطلبات</h2><a class="link-muted" href="/admin/requests">الكل</a></div>
    ${latestRequests.length ? latestRequests.map((r) => `
      <a class="list-row" href="/admin/requests/${r.id}">
        <div><strong>${esc(r.subject)}</strong><small>${esc(r.customer_name)} · ${dt(r.created_at)}</small></div>
        ${statusPill(r.status)}
      </a>`).join('') : '<p class="muted">مفيش طلبات.</p>'}
  </div>
  <div class="card-panel">
    <div class="panel-head"><h2>آخر عمليات الدخول</h2><a class="link-muted" href="/admin/logins">الكل</a></div>
    ${latestLogins.length ? latestLogins.map((l) => `
      <div class="list-row">
        <div><strong>${esc(l.email)}</strong><small>${dt(l.at)} · ${esc(l.ip || '—')}</small></div>
        <span class="pill ${l.ok ? 'pill-open' : 'pill-closed'}">${l.ok ? 'ناجح' : 'فاشل'}</span>
      </div>`).join('') : '<p class="muted">مفيش عمليات دخول.</p>'}
  </div>
</div>`;
}

function adminCars({ cars, csrf }) {
  return `
<div class="section-head"><h1>إدارة العربيات</h1><span class="muted small">${num(cars.length)} عربية</span></div>
<form method="post" action="/admin/cars" enctype="multipart/form-data" class="form card-panel grid-form">
  <input type="hidden" name="_csrf" value="${esc(csrf)}">
  <label>الماركة<input name="brand" required maxlength="40" placeholder="كيا"></label>
  <label>الموديل<input name="model" required maxlength="60" placeholder="سبورتاج"></label>
  <label>سنة الصنع<input name="year" type="number" required min="1980" max="2030" value="2024"></label>
  <label>السعر (ج.م)<input name="price" type="number" required min="1000" step="1000" placeholder="1200000"></label>
  <label>العداد (كم)<input name="km" type="number" min="0" value="0"></label>
  <label>النوع<select name="type"><option>سيدان</option><option>SUV</option><option>هاتشباك</option><option>بيك أب</option><option>كوبيه</option></select></label>
  <label>الفتيس<select name="transmission"><option>أوتوماتيك</option><option>مانيوال</option></select></label>
  <label>الوقود<select name="fuel"><option>بنزين</option><option>ديزل</option><option>هجين</option><option>كهرباء</option></select></label>
  <label>اللون<input name="color" maxlength="30" placeholder="أسود"></label>
  <label class="span2">صورة العربية (JPG/PNG/WebP، أقصى ٣ ميجا)<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label>
  <label class="span2">وصف<textarea name="description" rows="3" maxlength="600"></textarea></label>
  <div class="span2"><button class="btn btn-lg" type="submit">إضافة العربية</button></div>
</form>
<div class="table-wrap">
<table class="table">
  <thead><tr><th>العربية</th><th>السنة</th><th>السعر</th><th>النوع</th><th></th></tr></thead>
  <tbody>
  ${cars.map((c) => `<tr>
    <td class="cell-car"><img src="/cars/${esc(c.image)}" alt=""><div><strong>${esc(c.brand)} ${esc(c.model)}</strong><small>#${c.id}</small></div></td>
    <td>${c.year}</td><td>${price(c.price)}</td><td>${esc(c.type)}</td>
    <td class="cell-actions">
      <form method="post" action="/admin/cars/${c.id}/delete" class="inline-form" data-confirm="متأكد إنك عايز تشيل ${esc(c.brand)} ${esc(c.model)}؟">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn btn-danger btn-sm" type="submit">حذف</button>
      </form>
    </td></tr>`).join('')}
  </tbody>
</table>
</div>`;
}

function adminRequests({ requests }) {
  return `
<div class="section-head"><h1>طلبات العملاء</h1><span class="muted small">${num(requests.length)} طلب</span></div>
${requests.length ? `<div class="list">${requests.map((r) => `
  <a class="list-row" href="/admin/requests/${r.id}">
    <div><strong>${esc(r.subject)}</strong><small>${esc(r.customer_name)} · ${esc(r.customer_email)} · ${dt(r.created_at)} · ${r.msg_count} رسالة</small></div>
    ${statusPill(r.status)}
  </a>`).join('')}</div>` : '<div class="empty"><h3>مفيش طلبات</h3><p>طلبات العملاء هتظهر هنا.</p></div>'}`;
}

function adminUsers({ users, temp, csrf }) {
  return `
<div class="section-head"><h1>العملاء</h1><span class="muted small">${num(users.length)} عميل مسجل</span></div>
${temp ? `<div class="flash">كلمة سر مؤقتة للعميل ${esc(temp.email)}: <strong class="mono">${esc(temp.password)}</strong> — تظهر مرة واحدة بس، ابعتله إياها وهو يغيّرها.</div>` : ''}
<div class="table-wrap">
<table class="table">
  <thead><tr><th>الاسم</th><th>الإيميل</th><th>الموبايل</th><th>مسجل من</th><th>طلبات</th><th></th></tr></thead>
  <tbody>${users.map((u) => `<tr>
    <td>${esc(u.name)}</td>
    <td class="mono">${esc(u.email)}</td>
    <td class="mono">${esc(u.phone || '—')}</td>
    <td>${dt(u.created_at)}</td>
    <td>${u.req_count}</td>
    <td class="cell-actions">
      <form method="post" action="/admin/users/${u.id}/reset" class="inline-form" data-confirm="تعمل كلمة سر جديدة للعميل ${esc(u.email)}؟">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn btn-ghost btn-sm" type="submit">إعادة تعيين كلمة السر</button>
      </form>
    </td></tr>`).join('')}</tbody>
</table></div>`;
}

function adminLogins({ events }) {
  return `
<div class="section-head"><h1>إشعارات الدخول</h1><span class="muted small">كل محاولة دخول بتتبعت كإيميل للمعرض</span></div>
<div class="table-wrap">
<table class="table">
  <thead><tr><th>الإيميل</th><th>النوع</th><th>النتيجة</th><th>IP</th><th>الوقت</th></tr></thead>
  <tbody>${events.map((e) => `<tr>
    <td>${esc(e.email)}</td><td>${e.kind === 'signup' ? 'حساب جديد' : e.kind === 'login' ? 'دخول' : e.kind === 'reset' ? 'إعادة تعيين كلمة سر' : 'محاولة'}</td>
    <td><span class="pill ${e.ok ? 'pill-open' : 'pill-closed'}">${e.ok ? 'ناجح' : 'فاشل'}</span></td>
    <td class="mono">${esc(e.ip || '—')}</td><td>${dt(e.at)}</td></tr>`).join('')}</tbody>
</table></div>`;
}

function adminOutbox({ mails }) {
  return `
<div class="section-head"><h1>الإيميلات</h1><span class="muted small">${num(mails.length)} إيميل — دي شكل الإيميلات اللي بتوصل لإيميل المعرض</span></div>
<div class="mail-list">${mails.map((m) => `
  <details class="mail-item">
    <summary><strong>${esc(m.subject)}</strong><span class="muted small">${dt(m.created_at)} · ${esc(m.to_addr)} · ${m.status === 'sent' ? 'اتبعت' : m.status === 'failed' ? 'فشل' : 'تجريبي'}</span></summary>
    <iframe class="mail-frame" srcdoc="${esc(m.html_body)}" sandbox title="معاينة الإيميل"></iframe>
  </details>`).join('')}</div>`;
}

function errorPage({ code, message }) {
  return `<section class="narrow center"><h1 class="big-code">${code}</h1><p class="muted">${esc(message)}</p><a class="btn" href="/">رجوع للمعرض</a></section>`;
}

module.exports = { layout, home, carDetail, authPage, newRequest, myRequests, thread, chatPage, chatBubble, adminShell, adminDash, adminCars, adminRequests, adminUsers, adminLogins, adminOutbox, errorPage, FLASH, esc, price, num, dt };
