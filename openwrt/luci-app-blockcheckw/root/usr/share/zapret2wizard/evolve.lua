-- evolve.lua — генератор и память «геномов» стратегий для Zapret2Wizard.
--
-- Геном = строка аргументов nfqws2, собранная из примитивов zapret2
-- (fake, multisplit, multidisorder, hostfakesplit, fakeddisorder, wssize, seqovl).
-- Служба не изобретает новые Lua-функции — она синтезирует НОВЫЕ КОМБИНАЦИИ
-- существующих примитивов и запоминает, какие из них работают у провайдера.
--
-- Режимы:
--   gen    <genomes.json> <provider> <corpus.txt> <domain> <count>
--   update <genomes.json> <provider> <candidates.json> <scan.json> <verified.json>
--
-- genomes.json: {"providers":{"<provider>":{"genomes":{"<id>":{"args":..,"ok":N,"fail":N,"best":B,"last":T}}}}}

local json = require("luci.jsonc")

local mode = arg[1] or ""

-- ---------------------------------------------------------------- утилиты -----

READ_CORRUPT = false
READ_CORRUPT_PATH = ""
local function shellq(v)
    return "'" .. tostring(v):gsub("'", "'\\''") .. "'"
end
local function self_pid()
    local f = io.open("/proc/self/stat", "r")
    if f then
        local line = f:read("*l")
        f:close()
        local pid = line and line:match("^(%d+)") or "0"
        return pid
    end
    return "0"
end
local function genomes_lock(path)
    local lock = path .. ".lock"
    local i = 0
    while true do
        os.execute("mkdir " .. shellq(lock) .. " 2>/dev/null")
        -- атомарное владение: O_EXCL через set -C; успех (rc 0) = мы владелец.
        local claimed = os.execute("sh -c 'set -C; echo " .. self_pid() .. " > " .. shellq(lock .. "/pid") .. " 2>/dev/null'")
        if claimed then return end
        local rf = io.open(lock .. "/pid", "r")
        local owner = (rf and rf:read("*a") or ""):match("^(%d+)") or ""
        if rf then rf:close() end
        -- чужой владелец: ждём или крадём мёртвый лок
        local alive = false
        if owner ~= "" and tonumber(owner) then
            local pf = io.open("/proc/" .. owner .. "/stat", "r")
            if pf then alive = true; pf:close() end
        end
        i = i + 1
        if (not alive) or i >= 15 then
            os.execute("rm -rf " .. shellq(lock) .. " 2>/dev/null")
            i = 0
        else
            os.execute("sleep 1")
        end
    end
end
local function genomes_unlock(path)
    os.execute("rm -rf " .. shellq(path .. ".lock") .. " 2>/dev/null")
end
local function writer_guard_genomes(path)
    if READ_CORRUPT then
        genomes_unlock(path)
        io.stderr:write("genomes.json повреждён; evidence сохранён: " .. READ_CORRUPT_PATH .. "\n")
        os.exit(2)
    end
end
local function read_json(path, no_quarantine)
    local f = io.open(path, "r")
    if not f then return nil end
    local data = f:read("*a")
    f:close()
    local ok, parsed = pcall(json.parse, data)
    if ok and parsed ~= nil then
        if not no_quarantine then READ_CORRUPT = false; READ_CORRUPT_PATH = "" end
        return parsed
    end
    if not no_quarantine then
        -- Битая база: сохраняем evidence и запрещаем писателям тихий reset.
        READ_CORRUPT = true
        READ_CORRUPT_PATH = path .. ".corrupt." .. tostring(os.time())
        os.rename(path, READ_CORRUPT_PATH)
    end
    return nil
end

local function write_json(path, obj)
    -- Атомарная запись: lock (mkdir), temp в той же директории, rename,
    -- предыдущая копия сохраняется в .bak. Отказ при битой базе — на стороне
    -- вызова (READ_CORRUPT), до вызова write_json.
    local tmp = path .. ".tmp." .. self_pid()
    local w = io.open(tmp, "w")
    if not w then return false end
    w:write(json.stringify(obj))
    w:flush()
    w:close()
    if not os.rename(path, path .. ".bak") then
        -- отсутствующего файла нет — это нормально при первой записи
    end
    if not os.rename(tmp, path) then
        os.remove(tmp)
        return false
    end
    os.execute("sync") -- durability best-effort на flash
    return true
end

local function hash(s)
    local h = 5381
    for i = 1, #s do
        h = (h * 31 + s:byte(i)) % 2147483647
    end
    return string.format("%08x", math.floor(h))
end

local function split(s, sep)
    local out = {}
    for part in string.gmatch(s, "([^" .. sep .. "]+)") do out[#out + 1] = part end
    return out
end

local function now_ts()
    local t = os.time()
    return t
end

-- Согласованная оценка стабильности и ранга генома по ok/fail/runs:
-- старые записи (без runs или с runs < ok+fail) пересчитываются по фактическому winrate,
-- а рейтинг использует нижнюю границу Вильсона (3/3 = 100% выше 8/24 = 33%).
local function effective_stability(g)
    local ok = tonumber(g and g.ok) or 0
    local fail = tonumber(g and g.fail) or 0
    local total = ok + fail
    local runs = tonumber(g and g.runs) or 0
    local okruns = tonumber(g and g.okruns) or 0
    if runs > 0 and total <= runs and (runs - okruns) >= fail then
        return math.floor(okruns * 100 / runs)
    end
    if total > 0 then
        return math.floor(ok * 100 / total)
    end
    return tonumber(g and g.stability) or 0
end

local function wilson_lower(ok, fail)
    local n = (ok or 0) + (fail or 0)
    if n <= 0 then return 0 end
    local z = 1.645
    local p = ok / n
    local z2 = z * z
    local num = p + z2 / (2 * n) - z * math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)
    local den = 1 + z2 / n
    local w = num / den
    return (w > 0) and w or 0
end

local function genome_score(g)
    local ok = tonumber(g and g.ok) or 0
    local fail = tonumber(g and g.fail) or 0
    local stab = effective_stability(g)
    local best = tonumber(g and g.best) or 0
    local bonus = 0
    if ok > 0 and type(g) == "table" then
        local is_yt = (g.target == "preset_youtube" or g.target == "youtube"
            or (type(g.targets) == "table" and (g.targets["preset_youtube"] ~= nil or g.targets["youtube"] ~= nil)))
        if is_yt then
            local al = tostring(g.args or ""):lower()
            if al:find("wssize_fixer", 1, true) then
                bonus = 750
            elseif al:find("wssize", 1, true) or al:find("data_phase_shield", 1, true) then
                bonus = 600
            end
        end
    end
    return wilson_lower(ok, fail) * 10000 + stab * 20 + math.min(best, 8388608) / 65536 + bonus
end

-- ------------------------------------------------------- пространство генов --

local POS = {
    "midsld",
    "1,midsld",
    "sld",
    "1,sniext+1,endhost-1",
    "1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1",
    "8,12",
    "host+1,midsld",
    "midsld,1220",
}

local FAKE_STYLES = {
    "fake:blob=0x00000000:tcp_md5:repeats=%d",
    "fake:blob=0x00000000:badsum:repeats=%d",
    "fake:blob=fake_default_tls:tcp_md5:repeats=%d",
    "fake:blob=fake_default_tls:tcp_seq=-10000:tcp_ack=-66000:repeats=%d",
    "fake:blob=blob_tls_clienthello_www_google_com:tcp_md5:repeats=%d",
    "fake:blob=0x00000000:ip_autottl=-2,3-20:repeats=%d",
    "fake:blob=0x00000000:tcp_seq=-10000:tcp_ack=-66000:repeats=%d",
}

local HOSTS = { "vk.com", "gosuslugi.ru", "sber.ru", "yandex.ru", "ozon.ru", "mail.ru" }

local WIZARD_STYLES = { "appdata", "ccs", "splitrec" }
local WIZARD_MODES = { "mix", "stealth", "aggressive" }
local WIZARD_DELAYS = { 15, 22, 30 }

local function wizard_dpi_enabled()
    return os.getenv("BCW_WIZARD_DPI") == "1"
end

-- Разбор генома на гены: сохраняем payload, range, seqovl/tls_mod, Wizard-техники и флаг circular.
local function parse_genome(args)
    local s = tostring(args or "")
    local g = {
        payload = s:match("%-%-payload=(%S+)") or "tls_client_hello",
        out_range = s:match("%-%-out%-range=(%S+)"),
        in_range = s:match("%-%-in%-range=(%S+)"),
        circular = s:find("%-%-lua%-desync=circular") ~= nil,
    }
    for tok in s:gmatch("%-%-lua%-desync=(%S+)") do
        if tok:find("^wssize") then
            g.prefix = tok
        elseif tok:find("^data_phase_shield") then
            g.shield = tok
        elseif tok:find("^temporal_choke") or tok:find("^sni_shadow_overlap")
            or tok:find("^tls_rec_poison") or tok:find("^poly_rotor") then
            g.wizard = tok
        elseif tok:find("^tls_client_hello_clone:") then
            g.clone = tok
        elseif tok:find("^multisplit:.*:badsum:") or tok:find("^multidisorder:.*:badsum:") then
            g.badsum_pair = tok
        elseif tok:find("^fake:") then
            g.fake = tok
        elseif tok:find("^fakeddisorder") or tok:find("^multisplit") or tok:find("^multidisorder") then
            g.split = tok
        elseif tok:find("^hostfakesplit") then
            g.hostfake = tok
        elseif tok:find("^rst") or tok:find("^syndata") or tok:find("^send:") then
            g.extra = tok
        end
    end
    return g
end

local function compose_genome(g)
    local parts = {}
    if g.out_range then parts[#parts + 1] = "--out-range=" .. g.out_range end
    if g.prefix then parts[#parts + 1] = "--lua-desync=" .. g.prefix end
    local eff_payload = (g.shield or g.badsum_pair) and "all" or (g.payload or "tls_client_hello")
    parts[#parts + 1] = "--payload=" .. eff_payload
    if g.in_range then parts[#parts + 1] = "--in-range=" .. g.in_range end
    if g.shield then parts[#parts + 1] = "--lua-desync=" .. g.shield end
    if g.wizard then parts[#parts + 1] = "--lua-desync=" .. g.wizard end
    if g.clone then parts[#parts + 1] = "--lua-desync=" .. g.clone end
    if g.fake then parts[#parts + 1] = "--lua-desync=" .. g.fake end
    if g.badsum_pair then parts[#parts + 1] = "--lua-desync=" .. g.badsum_pair end
    if g.hostfake and not g.wizard and not g.clone and not g.badsum_pair then
        parts[#parts + 1] = "--lua-desync=" .. g.hostfake
    end
    if g.split then parts[#parts + 1] = "--lua-desync=" .. g.split end
    if g.extra then parts[#parts + 1] = "--lua-desync=" .. g.extra end
    return table.concat(parts, " ")
end

-- Случайный элемент набора. Объявлено ДО crossover: Lua резолвит имена
-- при компиляции, и вызов из функции, объявленной выше, уходил в глобал nil
-- (плавающая ошибка "attempt to call global 'random_of'").
local function random_of(t)
    return t[math.random(#t)]
end

-- Кроссовер: берём фейк у одного родителя, нарезку у другого.
local function crossover(a, b)
    local ga, gb = parse_genome(a), parse_genome(b)
    -- Многоветвевые circular-связки не режем: их синтаксис стратегий нельзя смешивать поэлементно.
    if ga.circular and gb.circular then return a end
    if ga.circular then ga = gb end
    if gb.circular then gb = ga end
    local use_a_clone = (math.random(1, 2) == 1)
    local clone_p = use_a_clone and (ga.clone and ga or gb) or (gb.clone and gb or ga)
    local child = {
        payload = (ga.payload == "all" or gb.payload == "all") and "all" or (ga.payload or gb.payload),
        prefix = (math.random(1, 2) == 1) and (ga.prefix or gb.prefix) or (gb.prefix or ga.prefix),
        shield = (math.random(1, 2) == 1) and (ga.shield or gb.shield) or (gb.shield or ga.shield),
        wizard = (math.random(1, 2) == 1) and (ga.wizard or gb.wizard) or (gb.wizard or ga.wizard),
        clone = clone_p.clone,
        fake = clone_p.clone and clone_p.fake or ((math.random(1, 2) == 1) and (ga.fake or gb.fake) or (gb.fake or ga.fake)),
        badsum_pair = (math.random(1, 2) == 1) and (ga.badsum_pair or gb.badsum_pair) or (gb.badsum_pair or ga.badsum_pair),
        split = (math.random(1, 2) == 1) and (gb.split or ga.split) or (ga.split or gb.split),
        hostfake = (math.random(1, 2) == 1) and (ga.hostfake or gb.hostfake) or (gb.hostfake or ga.hostfake),
        extra = (math.random(1, 3) == 1) and (ga.extra or gb.extra) or nil,
    }
    -- Защита инварианта: fake:blob=hs* валиден только в паре со своим tls_client_hello_clone.
    if not child.clone and child.fake and child.fake:find("blob=hs") then
        child.fake = string.format(random_of(FAKE_STYLES), math.random(2, 6))
    end
    -- мутация: меняем позицию (сохраняя seqovl/pattern/tcp_md5), либо добавляем seqovl=1
    if child.split and math.random(1, 3) == 1 then
        local pos = random_of(POS)
        if child.split:find(":pos=") then
            child.split = child.split:gsub(":pos=[^:]+", ":pos=" .. pos, 1)
        else
            local kind, rest = child.split:match("^([^:]+):(.*)$")
            if kind and rest then
                child.split = kind .. ":pos=" .. pos .. ((math.random(1, 2) == 1) and ":seqovl=1" or "")
            end
        end
    end
    if child.wizard and math.random(1, 2) == 1 then
        if child.wizard:find("^tls_rec_poison") then
            child.wizard = child.wizard:gsub("style=[A-Za-z]+", "style=" .. random_of(WIZARD_STYLES), 1)
        elseif child.wizard:find("^poly_rotor") then
            child.wizard = child.wizard:gsub("mode=[A-Za-z]+", "mode=" .. random_of(WIZARD_MODES), 1)
        elseif child.wizard:find("^temporal_choke") then
            child.wizard = child.wizard:gsub("delay=[0-9]+", "delay=" .. tostring(random_of(WIZARD_DELAYS)), 1)
        end
    end
    if child.wizard or child.clone or child.badsum_pair then
        child.hostfake = nil
    end
    if child.wizard and not child.shield then
        child.split = nil
    end
    return compose_genome(child)
end


-- Собрать геном: необязательный wssize-префикс, TSPU 3.0 ветки (клон-фейк /
-- send-эхо / data-фаза payload=all), fake и нарезка в разном порядке.
local function build_genome(rng)
    if rng < 0.15 then
        local rep = math.random(2, 6)
        local extra = (math.random(1, 2) == 1) and (" --lua-desync=multidisorder:pos=" .. random_of(POS)) or ""
        if math.random(1, 2) == 1 then
            local cfool = (math.random(1, 2) == 1) and "badsum" or "tcp_md5"
            return string.format("--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 --lua-desync=fake:blob=hs1:tcp_seq=-#hs1:%s:repeats=%d%s", cfool, math.min(rep, 3), extra)
        end
        return string.format("--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 --lua-desync=fake:blob=hs1:tcp_md5:repeats=%d%s", rep, extra)
    elseif rng < 0.25 then
        return "--payload=tls_client_hello --lua-desync=send:repeats=2 --lua-desync=multidisorder:pos=" .. random_of(POS)
    elseif rng < 0.40 then
        local rep = (math.random(1, 2) == 1) and 2 or 4
        local mode = (math.random(1, 2) == 1) and "multisplit" or "multidisorder"
        return string.format(
            "--payload=all --lua-desync=%s:blob=fake_default_tls:badsum:pos=2:nodrop:repeats=%d --lua-desync=%s:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1",
            mode, rep, mode
        )
    elseif wizard_dpi_enabled() and rng < 0.56 then
        local wpick = math.random(1, 5)
        local fool = random_of({ "tcp_ts=-600000", "tcp_md5", "badsum" })
        if wpick == 1 then
            return string.format("--payload=tls_client_hello --lua-desync=temporal_choke:pos=midsld:delay=%d:decoy=%d:%s",
                random_of(WIZARD_DELAYS), math.random(0, 1), fool)
        elseif wpick == 2 then
            return "--payload=tls_client_hello --lua-desync=sni_shadow_overlap:split=midsld:overlap=16:" .. fool
        elseif wpick == 3 then
            return string.format("--payload=tls_client_hello --lua-desync=tls_rec_poison:style=%s:order=rev:%s",
                random_of(WIZARD_STYLES), fool)
        elseif wpick == 4 then
            return string.format("--payload=tls_client_hello --lua-desync=poly_rotor:mode=%s:delay_max=22:%s",
                random_of(WIZARD_MODES), fool)
        else
            return "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:" .. fool
                .. " --lua-desync=tls_rec_poison:style=appdata:order=rev:" .. fool
        end
    end

    local prefix = ""
    local parts = {}
    if math.random(1, 3) == 1 then
        prefix = (math.random(1, 2) == 1) and "--lua-desync=wssize_fixer:wsize=1:scale=6 " or "--lua-desync=wssize:wsize=1:scale=6 "
    end

    local order = math.random(1, 3)
    local pos = random_of(POS)
    local seq = (math.random(1, 3) == 1) and ":seqovl=1" or ""
    local fake = nil
    if math.random(1, 2) == 1 then
        fake = string.format(random_of(FAKE_STYLES), math.random(2, 6))
    end

    local split
    local kind = math.random(1, 3)
    if kind == 1 then
        split = "multisplit:pos=" .. pos .. seq
    elseif kind == 2 then
        split = "multidisorder:pos=" .. pos .. seq
    else
        split = "fakeddisorder:pos=" .. pos .. (math.random(1, 2) == 1 and ":tcp_md5" or "")
    end

    if fake and order >= 2 then
        parts[#parts + 1] = "--lua-desync=" .. fake
        parts[#parts + 1] = "--lua-desync=" .. split
    elseif fake then
        parts[#parts + 1] = "--lua-desync=" .. split
        parts[#parts + 1] = "--lua-desync=" .. fake
    else
        -- без фейка: иногда добавляем hostfake как самостоятельную технику
        if math.random(1, 3) == 1 then
            parts[#parts + 1] = "--lua-desync=hostfakesplit:host=" .. random_of(HOSTS) .. ":tcp_ts=-600000"
        end
        parts[#parts + 1] = "--lua-desync=" .. split
    end

    return prefix .. "--payload=tls_client_hello " .. table.concat(parts, " ")
end

-- -------------------------------------------------------------- режим gen ----

-- Эволюционная память исторически раскладывалась по РАЗНЫМ ключам провайдера:
-- ключ строится из строки ISP и block_type («AS12389» до fallback из
-- /etc/zapret2wizard/provider, «ASN_AS12389_sni_blocked» после, «auto_unknown»
-- без ISP). Из-за этого ранее найденные стратегии становились недоступны,
-- эволюция генерировала только случайные кандидаты и выдавала «0 рабочих».
local function provider_tokens(provider)
    local t = {}
    for tok in tostring(provider or ""):upper():gmatch("ASN?[%s_%-]*([0-9]+)") do
        t[#t + 1] = tok
    end
    return t
end

local function sibling_providers(db, provider)
    local out = { provider }
    local seen = { [provider] = true }
    local toks = provider_tokens(provider)
    for k in pairs((db and db.providers) or {}) do
        if not seen[k] then
            local norm = tostring(k):upper()
            local match = false
            for _, tok in ipairs(toks) do
                if norm:find(tok, 1, true) then match = true; break end
            end
            if not match and (norm:find("AUTO", 1, true) or norm:find("DEFAULT", 1, true) or norm:find("UNKNOWN", 1, true)) then
                match = true
            end
            if match then seen[k] = true; out[#out + 1] = k end
        end
    end
    return out
end

local function merge_targets_map(dst, src)
    if type(src) ~= "table" then return end
    dst.targets = type(dst.targets) == "table" and dst.targets or {}
    for tkey, tv in pairs(src) do
        if type(tv) == "table" then
            local cur = dst.targets[tkey]
            if not cur then
                dst.targets[tkey] = {
                    ok = tv.ok or 0,
                    fail = tv.fail or 0,
                    best = tv.best or 0,
                    stability = tv.stability or 0,
                    last = tv.last or 0,
                }
            else
                cur.ok = math.max(cur.ok or 0, tv.ok or 0)
                cur.fail = math.min(cur.fail or 0, tv.fail or 0)
                cur.best = math.max(cur.best or 0, tv.best or 0)
                cur.stability = math.max(cur.stability or 0, tv.stability or 0)
                cur.last = math.max(cur.last or 0, tv.last or 0)
            end
        end
    end
end

local function merged_genomes(db, provider)
    local prov = db.providers[provider] or { genomes = {} }
    db.providers[provider] = prov
    prov.genomes = prov.genomes or {}
    local merged = {}
    for _, key in ipairs(sibling_providers(db, provider)) do
        local p = db.providers[key]
        if p and p.genomes then
            for _, g in pairs(p.genomes) do
                local a = g and g.args
                if a and a ~= "" then
                    local mine = merged[a]
                    if not mine then
                        merged[a] = g
                    else
                        mine.ok = math.max(mine.ok or 0, g.ok or 0)
                        mine.fail = math.min(mine.fail or 0, g.fail or 0)
                        mine.stability = math.max(mine.stability or 0, g.stability or 0)
                        mine.best = math.max(mine.best or 0, g.best or 0)
                        if (not mine.target or mine.target == "") and g.target and g.target ~= "" then
                            mine.target = g.target
                        end
                        merge_targets_map(mine, g.targets)
                    end
                end
            end
        end
    end
    return merged
end

-- Перелить родственные бакеты в текущий ключ: дальнейшие прогоны читают один
-- ключ, а стратегии из старых ключей не теряются. Идемпотентно.
local function adopt_merged(db, provider)
    local prov = db.providers[provider]
    if not prov then return 0 end
    local merged = merged_genomes(db, provider)
    local added = 0
    for args, g in pairs(merged) do
        local id = hash(args)
        local mine = prov.genomes[id]
        if not mine then
            prov.genomes[id] = g
            added = added + 1
        else
            mine.ok = math.max(mine.ok or 0, g.ok or 0)
            mine.fail = math.min(mine.fail or 0, g.fail or 0)
            mine.stability = math.max(mine.stability or 0, g.stability or 0)
            mine.best = math.max(mine.best or 0, g.best or 0)
            if (not mine.target or mine.target == "") and g.target and g.target ~= "" then
                mine.target = g.target
            end
            merge_targets_map(mine, g.targets)
        end
    end
    return added
end
local function strategy_family(args)
    local s = tostring(args or "")
    if s:find("circular", 1, true) then return "circular" end
    if s:find("temporal_choke", 1, true) then return "wizard_temporal" end
    if s:find("sni_shadow_overlap", 1, true) then return "wizard_shadow" end
    if s:find("tls_rec_poison", 1, true) then return "wizard_recpoison" end
    if s:find("poly_rotor", 1, true) then return "wizard_poly" end
    if s:find("data_phase_shield", 1, true) then return "wizard_shield" end
    if s:find("tls_client_hello_clone", 1, true) then return "clone" end
    if s:find("lua%-desync=send:") then return "send" end
    if s:find(":badsum:", 1, true) and s:find(":nodrop", 1, true) then return "data_badsum" end
    if s:find("wssize", 1, true) then return "wssize" end
    if s:find("hostfakesplit", 1, true) then return "hostfake" end
    if s:find("ip_autottl", 1, true) or s:find("ip_ttl=", 1, true) then return "autottl" end
    if s:find("seqovl=", 1, true) then return "seqovl" end
    if s:find("fakeddisorder", 1, true) then return "fakeddisorder" end
    if s:find("multidisorder", 1, true) then return "multidisorder" end
    if s:find("multisplit", 1, true) then return "multisplit" end
    if s:find("fake:", 1, true) then return "fake" end
    return "other"
end

local function mode_gen()
    local genomes_path = arg[2]
    local provider = arg[3] or "default"
    local corpus_path = arg[4]
    local domain = arg[5]
    local count = tonumber(arg[6] or "16") or 16
    local target_name = arg[7] or ""
    if target_name == "nil" or target_name == "all" then target_name = "" end

    math.randomseed(now_ts() + (os.time() % 1000))

    local db = read_json(genomes_path) or { providers = {} }
    local corrupt = READ_CORRUPT
    db.providers = db.providers or {}
    local prov = db.providers[provider] or { genomes = {} }
    db.providers[provider] = prov
    prov.genomes = prov.genomes or {}

    -- Короткий cooldown (24 ч) для недавно провалившихся кандидатов, чтобы
    -- эволюция не тратила слоты повторно на заведомо мёртвые мутации.
    local failed_skip = {}
    local now = now_ts()
    if type(prov.failed) == "table" then
        for fid, fts in pairs(prov.failed) do
            if tonumber(fts) and (now - tonumber(fts)) <= 86400 then
                failed_skip[fid] = true
            end
        end
    end

    -- Режим эксплуатации: сначала проверенные геномы именно для целевого
    -- пресета, затем проверенные геномы провайдера того же ASN.
    local adopted = adopt_merged(db, provider)
    local merged = merged_genomes(db, provider)
    local target_known, other_known = {}, {}
    for _, g in pairs(merged) do
        if g.args and (g.ok or 0) > 0 then
            local rec = { args = g.args, score = genome_score(g) }
            local is_tgt = (target_name ~= "") and (
                g.target == target_name
                or (type(g.targets) == "table" and g.targets[target_name] ~= nil)
            )
            if is_tgt then
                target_known[#target_known + 1] = rec
            else
                other_known[#other_known + 1] = rec
            end
        end
    end
    table.sort(target_known, function(a, b) return a.score > b.score end)
    table.sort(other_known, function(a, b) return a.score > b.score end)
    local known = {}
    for _, r in ipairs(target_known) do known[#known + 1] = r end
    for _, r in ipairs(other_known) do known[#known + 1] = r end

    local chosen, seen = {}, {}
    local exploit = math.min(#known, math.floor(count / 2))
    for i = 1, exploit do
        chosen[#chosen + 1] = known[i].args
        seen[known[i].args] = true
    end

    -- кроссовер: скрещиваем пары лучших геномов
    local crossed = 0
    if #known >= 2 then
        local pairs_n = math.min(#known - 1, math.floor(count / 3))
        for i = 1, pairs_n do
            local parent_a = known[i].args
            local parent_b = known[i + 1].args
            -- один кривой кроссовер не должен обнулять весь подбор
            local okc, child = pcall(crossover, parent_a, parent_b)
            if okc and child and not seen[child] and not failed_skip[hash(child)] then
                seen[child] = true
                chosen[#chosen + 1] = child
                crossed = crossed + 1
            end
        end
    end

    -- исследование: новые комбинации (пропускаем недавно провалившиеся)
    local guard = 0
    while #chosen < count and guard < count * 25 do
        guard = guard + 1
        local args = build_genome(math.random())
        if not seen[args] and not failed_skip[hash(args)] then
            seen[args] = true
            chosen[#chosen + 1] = args
        end
    end
    -- если строгий фильтр исчерпал попытки, добираем без failed_skip
    guard = 0
    while #chosen < count and guard < count * 10 do
        guard = guard + 1
        local args = build_genome(math.random())
        if not seen[args] then
            seen[args] = true
            chosen[#chosen + 1] = args
        end
    end

    local candidates = {}
    local corpus = io.open(corpus_path, "w")
    for i, args in ipairs(chosen) do
        local id = hash(args)
        candidates[#candidates + 1] = { id = id, args = args }
        if corpus then
            corpus:write("curl_test_https_tls13 ipv4 ", domain, " : nfqws2 ", args, "\n")
        end
    end
    if corpus then corpus:close() end

    -- кандидаты кладём рядом с корпусом: helper читает <corpus>.candidates
    write_json(corpus_path .. ".candidates", candidates)
    print(json.stringify({ provider = provider, target = target_name, generated = #candidates, exploit = exploit, crossed = crossed }))
end

-- ----------------------------------------------------------- режим update ----

local function mode_update()
    local genomes_path = arg[2]
    local provider = arg[3] or "default"
    local candidates_path = arg[4]
    local scan_path = arg[5]
    local verified_path = arg[6]
    local target_name = arg[7] or ""
    if target_name == "nil" then target_name = "" end

    genomes_lock(genomes_path)
    local db = read_json(genomes_path) or { providers = {} }
    writer_guard_genomes(genomes_path)
    db.providers = db.providers or {}
    local prov = db.providers[provider] or { genomes = {} }
    db.providers[provider] = prov
    prov.genomes = prov.genomes or {}
    prov.failed = type(prov.failed) == "table" and prov.failed or {}
    -- переносим стратегии из старых ключей провайдера, иначе статистика
    -- «теряется» при смене ключа (ISP/block_type)
    adopt_merged(db, provider)

    -- Очищаем старые мёртвые записи (ok=0, fail>0) и просроченный failed-кэш (>24 ч),
    -- чтобы память проверенных геномов не засорялась нерабочими кандидатами.
    local now = now_ts()
    for gid, gg in pairs(prov.genomes) do
        if type(gg) ~= "table" or not gg.args or ((tonumber(gg.ok) or 0) <= 0 and (tonumber(gg.fail) or 0) > 0) then
            prov.genomes[gid] = nil
        end
    end
    for fid, fts in pairs(prov.failed) do
        if not tonumber(fts) or (now - tonumber(fts)) > 86400 then
            prov.failed[fid] = nil
        end
    end

    local candidates = read_json(candidates_path, true) or {}
    local scan = read_json(scan_path, true) or {}
    -- verified_path: текстовый файл, по строке "id|ok|bytes|runs|okruns"
    local verified_map = {}
    do
        local vf = io.open(verified_path, "r")
        if vf then
            for line in vf:lines() do
                local id, ok, bytes, runs, okruns = line:match("^(%x+)|([01])|(%d+)|(%d+)|(%d+)$")
                if id then
                    verified_map[id] = {
                        ok = (ok == "1"),
                        bytes = tonumber(bytes) or 0,
                        runs = tonumber(runs) or 1,
                        okruns = tonumber(okruns) or ((ok == "1") and 1 or 0),
                    }
                end
            end
            vf:close()
        end
    end

    -- какие args прошли пробу
    local scan_ok = {}
    for _, s in ipairs(scan.strategies or {}) do
        local a = (type(s) == "table" and s.args) or s
        if a then scan_ok[a] = true end
    end

    local touched, learned = 0, 0
    for _, c in ipairs(candidates) do
        local args = c.args
        if args then
            local v = verified_map[c.id]
            local g = prov.genomes[c.id]
            if v and v.ok then
                if not g then
                    g = { args = args, ok = 0, fail = 0, best = 0, last = 0 }
                    prov.genomes[c.id] = g
                end
                prov.failed[c.id] = nil
                g.last = now
                g.scan_ok = true
                if target_name ~= "" then
                    g.target = target_name
                    g.targets = type(g.targets) == "table" and g.targets or {}
                end
                local pre_total = (g.ok or 0) + (g.fail or 0)
                if pre_total > (g.runs or 0) or ((g.runs or 0) - (g.okruns or 0)) < (g.fail or 0) then
                    g.runs = pre_total
                    g.okruns = g.ok or 0
                end
                g.runs = (g.runs or 0) + (v.runs or 1)
                g.okruns = (g.okruns or 0) + (v.okruns or 0)
                if g.runs > 0 then
                    g.stability = math.floor(g.okruns * 100 / g.runs)
                end
                g.ok = (g.ok or 0) + 1
                if (v.bytes or 0) > (g.best or 0) then g.best = v.bytes end
                learned = learned + 1
                if target_name ~= "" then
                    local tg = g.targets[target_name] or { ok = 0, fail = 0, best = 0, stability = 0, last = 0 }
                    tg.last = g.last
                    tg.ok = (tg.ok or 0) + 1
                    if (v.bytes or 0) > (tg.best or 0) then tg.best = v.bytes end
                    local tr = (tg.ok or 0) + (tg.fail or 0)
                    if tr > 0 then tg.stability = math.floor((tg.ok or 0) * 100 / tr) end
                    g.targets[target_name] = tg
                end
                touched = touched + 1
            elseif g and (tonumber(g.ok) or 0) > 0 then
                -- Ранее рабочий геном дал сбой: честно обновляем его статистику.
                g.last = now
                g.scan_ok = scan_ok[args] and true or false
                if v then
                    local pre_total = (g.ok or 0) + (g.fail or 0)
                    if pre_total > (g.runs or 0) or ((g.runs or 0) - (g.okruns or 0)) < (g.fail or 0) then
                        g.runs = pre_total
                        g.okruns = g.ok or 0
                    end
                    g.runs = (g.runs or 0) + (v.runs or 1)
                    g.okruns = (g.okruns or 0) + (v.okruns or 0)
                    g.fail = (g.fail or 0) + 1
                    if g.runs > 0 then g.stability = math.floor(g.okruns * 100 / g.runs) end
                    if target_name ~= "" and type(g.targets) == "table" and g.targets[target_name] then
                        local tg = g.targets[target_name]
                        tg.last = now
                        tg.fail = (tg.fail or 0) + 1
                        local tr = (tg.ok or 0) + (tg.fail or 0)
                        if tr > 0 then tg.stability = math.floor((tg.ok or 0) * 100 / tr) end
                    end
                elseif not scan_ok[args] then
                    g.fail = (g.fail or 0) + 1
                    g.runs = (g.runs or 0) + 1
                    g.stability = effective_stability(g)
                end
                touched = touched + 1
            else
                -- Новый кандидат не подтвердился: в память проверенных не добавляем,
                -- запоминаем хэш на 24 ч в prov.failed, чтобы не повторять впустую.
                if v or not scan_ok[args] then
                    prov.failed[c.id] = now
                    touched = touched + 1
                end
            end
        end
    end

    -- Ограничим failed-кэш 120 свежими записями.
    local fids = {}
    for fid in pairs(prov.failed) do fids[#fids + 1] = fid end
    if #fids > 120 then
        table.sort(fids, function(a, b) return (tonumber(prov.failed[a]) or 0) > (tonumber(prov.failed[b]) or 0) end)
        for i = 121, #fids do prov.failed[fids[i]] = nil end
    end

    -- ограничим память: держим 200 лучших проверенных геномов провайдера
    local ids = {}
    for id in pairs(prov.genomes) do ids[#ids + 1] = id end
    if #ids > 200 then
        table.sort(ids, function(a, b)
            return genome_score(prov.genomes[a]) > genome_score(prov.genomes[b])
        end)
        for i = 201, #ids do prov.genomes[ids[i]] = nil end
    end

    write_json(genomes_path, db)
    genomes_unlock(genomes_path)
    print(json.stringify({ provider = provider, touched = touched, learned = learned, total = #ids }))
end


-- ------------------------------------------------ режим provider/shortlist ----

local function mode_provider()
    local status_path = arg[2] or "/tmp/blockcheckw_status.json"
    local st = read_json(status_path, true) or {}
    local isp = tostring(st.isp or st.provider or "")
    -- Убираем хвост «| IP | City, Region, CC» из вывода blockcheckw,
    -- а также любые IPv4/IPv6 и непостоянный block_type, чтобы смена
    -- динамического IP провайдера не создавала пустую корзину геномов.
    isp = isp:gsub("%s*|.*$", "")
    isp = isp:gsub("%d+%.%d+%.%d+%.%d+", "")
    isp = isp:gsub("[%x:]+:[%x:]+", "")
    isp = isp:gsub("^%s+", ""):gsub("%s+$", "")
    if isp == "" or isp == "nil" or isp == "unknown" or isp == "auto" then
        print("auto_unknown")
        return
    end
    local key = isp:gsub("[^%w%-%._]", "_"):gsub("_+", "_"):gsub("^_+", ""):gsub("_+$", "")
    if key == "" then
        print("auto_unknown")
        return
    end
    if #key > 64 then key = key:sub(1, 64):gsub("_+$", "") end
    print(key)
end

local function mode_shortlist()
    local candidates_path = arg[2]
    local scan_path = arg[3]
    local limit = tonumber(arg[4] or "3") or 3

    local candidates = read_json(candidates_path, true) or {}

    -- scan пишет либо JSON-отчёт, либо текстовый список рабочих args
    local ok = {}
    local scan = read_json(scan_path, true)
    if scan and scan.strategies then
        for _, s in ipairs(scan.strategies) do
            local a = (type(s) == "table" and s.args) or s
            if a then ok[a] = true end
        end
    else
        local f = io.open(scan_path, "r")
        if f then
            for line in f:lines() do
                local a = line:match("^(%-%-.-)%s*$")
                if a then ok[a] = true end
            end
            f:close()
        end
    end

    -- Чередуем прошедших пробу round-robin по семействам DPI (первого кандидата
    -- сохраняем первым, т.к. helper ставит туда текущую рабочую стратегию).
    local all = limit <= 0
    local matched = {}
    for _, c in ipairs(candidates) do
        if c.args and ok[c.args] then
            matched[#matched + 1] = c
        end
    end
    local ordered = {}
    if #matched > 0 then
        ordered[1] = matched[1]
        local fam_order, buckets = {}, {}
        for i = 2, #matched do
            local c = matched[i]
            local fam = strategy_family(c.args)
            if not buckets[fam] then
                buckets[fam] = {}
                fam_order[#fam_order + 1] = fam
            end
            buckets[fam][#buckets[fam] + 1] = c
        end
        local progressed = true
        local idx = 1
        while progressed do
            progressed = false
            for _, fam in ipairs(fam_order) do
                local b = buckets[fam]
                if b[idx] then
                    ordered[#ordered + 1] = b[idx]
                    progressed = true
                end
            end
            idx = idx + 1
        end
    end
    local n = 0
    for _, c in ipairs(ordered) do
        print(c.id .. "|" .. c.args)
        n = n + 1
        if not all and n >= limit then break end
    end
end

-- --------------------------------------------- режимы history и status -------

local function read_pairs(path)
    local out = {}
    local f = io.open(path, "r")
    if f then
        for line in f:lines() do
            local k, v = line:match("^([%w_]+)=(.*)$")
            if k then out[k] = v end
        end
        f:close()
    end
    return out
end

local function mode_history()
    local genomes_path = arg[2]
    local provider = arg[3] or "default"
    local stats_path = arg[4]

    genomes_lock(genomes_path)
    local db = read_json(genomes_path) or { providers = {} }
    writer_guard_genomes(genomes_path)
    db.providers = db.providers or {}
    local prov = db.providers[provider] or { genomes = {} }
    db.providers[provider] = prov
    prov.history = prov.history or {}

    local st = read_pairs(stats_path)
    local n = 0
    for _ in pairs(prov.genomes) do n = n + 1 end

    prov.history[#prov.history + 1] = {
        ts = now_ts(),
        target = (st.target and st.target ~= "") and st.target or nil,
        generated = tonumber(st.generated) or 0,
        crossed = tonumber(st.crossed) or 0,
        exploit = tonumber(st.exploit) or 0,
        stable = tonumber(st.stable) or 0,
        applied = st.applied or "",
        total = n,
    }

    -- храним 30 последних поколений
    while #prov.history > 30 do table.remove(prov.history, 1) end

    write_json(genomes_path, db)
    genomes_unlock(genomes_path)
    print(json.stringify({ ok = true, total = n, generations = #prov.history }))
end

local function is_running()
    local f = io.open("/tmp/bcw_evolve.running", "r")
    if not f then return false, 0 end
    local pid = tonumber(f:read("*a")) or 0
    f:close()
    if pid <= 0 then return false, 0 end
    local ok = os.execute("kill -0 " .. pid .. " 2>/dev/null")
    return ok == true or ok == 0, pid
end

local function mode_status()
    local genomes_path = arg[2]
    local provider = arg[3] or "default"
    local filter_target = arg[4] or ""
    if filter_target == "all" or filter_target == "nil" then filter_target = "" end

    local db = read_json(genomes_path) or { providers = {} }
    local corrupt = READ_CORRUPT
    db.providers = db.providers or {}
    local prov = db.providers[provider] or { genomes = {}, history = {} }
    db.providers[provider] = prov
    -- показываем объединённую память (свои + старые ключи того же ASN)
    local merged = merged_genomes(db, provider)

    local running, pid = is_running()

    -- прогресс текущего прогона (пишет helper в /tmp/bcw_evolve.progress)
    local phase, prog_done, prog_total = nil, nil, nil
    local pf = io.open("/tmp/bcw_evolve.progress", "r")
    if pf then
        for line in pf:lines() do
            local k, v = line:match("^(%w+)=(.*)$")
            if k == "phase" and v ~= "" then phase = v end
            if k == "done" and v ~= "" then prog_done = tonumber(v) end
            if k == "total" and v ~= "" then prog_total = tonumber(v) end
        end
        pf:close()
    end

    local by_target = {}
    local top = {}
    local failed_seen = {}
    local failed_count = 0
    for _, skey in ipairs(sibling_providers(db, provider)) do
        local sp = db.providers[skey]
        if sp and type(sp.failed) == "table" then
            for fid in pairs(sp.failed) do
                if not failed_seen[fid] then
                    failed_seen[fid] = true
                    failed_count = failed_count + 1
                end
            end
        end
    end
    for id, g in pairs(merged) do
        if g.args then
            if (tonumber(g.ok) or 0) <= 0 then
                failed_count = failed_count + 1
            else
                local tlist = {}
                local tseen = {}
                if type(g.target) == "string" and g.target ~= "" then
                    tseen[g.target] = true
                    tlist[#tlist + 1] = g.target
                end
                if type(g.targets) == "table" then
                    for tk in pairs(g.targets) do
                        if type(tk) == "string" and tk ~= "" and not tseen[tk] then
                            tseen[tk] = true
                            tlist[#tlist + 1] = tk
                        end
                    end
                end
                if #tlist == 0 then
                    by_target["_untagged"] = (by_target["_untagged"] or 0) + 1
                else
                    for _, tk in ipairs(tlist) do
                        by_target[tk] = (by_target[tk] or 0) + 1
                    end
                end
                local matches = (filter_target == "")
                if not matches then
                    if tseen[filter_target] then matches = true
                    elseif filter_target == "_untagged" and #tlist == 0 then matches = true end
                end
                if matches then
                    local exact_score = genome_score(g)
                    top[#top + 1] = {
                        id = hash(g.args),
                        args = g.args,
                        target = (type(g.target) == "string" and g.target ~= "") and g.target or nil,
                        targets = (#tlist > 0) and tlist or nil,
                        ok = g.ok or 0,
                        fail = g.fail or 0,
                        runs = g.runs,
                        okruns = g.okruns,
                        best = g.best or 0,
                        stability = effective_stability(g),
                        score = math.floor(exact_score),
                        last = g.last or 0,
                        _score = exact_score,
                    }
                end
            end
        end
    end
    -- Ранжируем по единой нижней границе Вильсона и стабильности (ok и fail).
    table.sort(top, function(a, b)
        if a._score ~= b._score then return a._score > b._score end
        if (a.stability or 0) ~= (b.stability or 0) then return (a.stability or 0) > (b.stability or 0) end
        return (a.best or 0) > (b.best or 0)
    end)

    local top_n = {}
    for i = 1, math.min(#top, 30) do
        top[i]._score = nil
        top[i].runs = nil
        top[i].okruns = nil
        top_n[i] = top[i]
    end

    local hist_map = {}
    local hist = {}
    for _, skey in ipairs(sibling_providers(db, provider)) do
        local sp = db.providers[skey]
        if sp and type(sp.history) == "table" then
            for _, h in ipairs(sp.history) do
                if type(h) == "table" then
                    local hk = tostring(h.ts or 0) .. "|" .. tostring(h.generated or 0) .. "|" .. tostring(h.applied or "")
                    if not hist_map[hk] then
                        hist_map[hk] = true
                        hist[#hist + 1] = h
                    end
                end
            end
        end
    end
    table.sort(hist, function(a, b) return (tonumber(a.ts) or 0) < (tonumber(b.ts) or 0) end)
    local hist_n = {}
    local start = math.max(1, #hist - 14)
    for i = start, #hist do hist_n[#hist_n + 1] = hist[i] end

    local last_run = 0
    if #hist > 0 then last_run = hist[#hist].ts or 0 end

    -- Время и режим читаем из UCI + реальной cron-записи bcw-evolve; fallback 06:10 / weekly.
    local nightly_enabled = true
    local ce = io.popen("uci -q get zapret2wizard.main.cron_evolve 2>/dev/null")
    if ce then
        local cv = ce:read("*l")
        ce:close()
        if cv and cv:match("^%s*0%s*$") then nightly_enabled = false end
    end
    local evolve_mode = "weekly"
    local cm = io.popen("uci -q get zapret2wizard.main.evolve_mode 2>/dev/null")
    if cm then
        local mv = cm:read("*l")
        cm:close()
        if mv and mv:match("^%s*daily%s*$") then evolve_mode = "daily" end
    end
    local nightly_last_path = os.getenv("BCW_NIGHTLY_LAST") or "/etc/zapret2wizard/.evolve_nightly_last.json"
    local nightly_last = read_json(nightly_last_path, true)
    if type(nightly_last) ~= "table" then nightly_last = nil end
    local lt = os.date("*t")
    local nh, nm = 6, 10
    local has_cron = false
    local cp = io.popen("grep 'bcw-evolve' /etc/crontabs/root 2>/dev/null")
    if cp then
        local cl = cp:read("*l")
        cp:close()
        if cl then
            local mm, hh = cl:match("^(%d+)%s+(%d+)")
            if mm and hh then nm = tonumber(mm); nh = tonumber(hh); has_cron = true end
        end
    end
    local next_run = 0
    if nightly_enabled and (has_cron or nightly_enabled) then
        if has_cron then
            next_run = os.time({ year = lt.year, month = lt.month, day = lt.day, hour = nh, min = nm, sec = 0 })
            if next_run <= now_ts() then next_run = next_run + 86400 end
        else
            next_run = 0
        end
    end

    print(json.stringify({
        provider = provider,
        running = running,
        pid = pid,
        phase = running and phase or nil,
        progress_done = running and prog_done or nil,
        progress_total = running and prog_total or nil,
        last_run = last_run,
        next_run = next_run,
        nightly_enabled = nightly_enabled and has_cron,
        nightly_last = nightly_last,
        schedule = { enabled = nightly_enabled and has_cron, hour = nh, minute = nm, mode = evolve_mode },
        by_target = by_target,
        total_genomes = #top,
        failed_count = failed_count,
        corrupt = corrupt or nil,
        history = hist_n,
        top = top_n,
    }))
end

-- ------------------------------------------- экспорт и импорт геномов --------

local function sanitize_provider(p)
    local s = tostring(p or "")
    s = s:gsub("%d+%.%d+%.%d+%.%d+", "")
    s = s:gsub("_+", "_"):gsub("%s+", " "):gsub("^[ _%-/,]+", ""):gsub("[ _%-/,]+$", "")
    if s == "" then s = "default" end
    return s:sub(1, 120)
end

local function mode_export()
    local genomes_path = arg[2]
    local provider = arg[3] or "default"
    local min_ok = tonumber(arg[4] or "1") or 1

    local db = read_json(genomes_path) or { providers = {} }
    db.providers = db.providers or {}
    local merged = merged_genomes(db, provider)

    local list = {}
    for _, g in pairs(merged) do
        if g.args and (g.ok or 0) >= min_ok then
            list[#list + 1] = {
                args = g.args,
                ok = g.ok or 0,
                fail = g.fail or 0,
                best = g.best or 0,
                stability = effective_stability(g),
            }
        end
    end
    table.sort(list, function(a, b)
        return genome_score(a) > genome_score(b)
    end)

    local clean_provider = sanitize_provider(provider)
    local asn = tostring(clean_provider):match("(AS%d+)") or (arg[5] or "")
    print(json.stringify({
        schema = 1,
        generator = "zapret2wizard",
        asn = asn,
        provider = clean_provider,
        exported_at = now_ts(),
        count = #list,
        genomes = list,
    }))
end

local function is_safe_nfqws_args(s)
    if type(s) ~= "string" then return false end
    local trimmed = s:gsub("^%s+", ""):gsub("%s+$", "")
    if #trimmed <= 10 or #trimmed > 1024 then return false end
    if trimmed:find("[\r\n%z;|&$<>(){}\\`\"']") then return false end
    local lower = trimmed:lower()
    for _, forbidden in ipairs({ "--lua-init", "--hostlist", "--ipset", "--pidfile", "--user", "--uid" }) do
        if lower:find(forbidden, 1, true) then return false end
    end
    local has_desync = false
    for tok in trimmed:gmatch("%S+") do
        if tok:match("^%-%-payload=[A-Za-z0-9_,%-]+$") then
            -- ok
        elseif tok:match("^%-%-out%-range=[A-Za-z0-9_,%-%+:=<>]+$") or tok:match("^%-%-in%-range=[A-Za-z0-9_,%-%+:=<>x]+$") then
            -- ok
        elseif tok:match("^%-%-lua%-desync=[A-Za-z0-9_,%.:%-%+=]+$") then
            has_desync = true
        else
            return false
        end
    end
    return has_desync
end

local function mode_import()
    local genomes_path = arg[2]
    local provider = arg[3] or "default"
    local src = arg[4]

    local incoming = read_json(src, true)
    if not incoming then
        print(json.stringify({ ok = false, error = "не удалось прочитать файл" }))
        return
    end

    local list = incoming.genomes or {}
    if type(list) ~= "table" then
        print(json.stringify({ ok = false, error = "нет поля genomes" }))
        return
    end

    genomes_lock(genomes_path)
    local db = read_json(genomes_path) or { providers = {} }
    writer_guard_genomes(genomes_path)
    db.providers = db.providers or {}
    local prov = db.providers[provider] or { genomes = {} }
    db.providers[provider] = prov
    prov.genomes = prov.genomes or {}

    local imported, updated, rejected = 0, 0, 0
    for _, g in ipairs(list) do
        local args = g.args
        if type(args) == "string" and is_safe_nfqws_args(args) then
            local id = hash(args)
            local cur = prov.genomes[id]
            if cur then
                cur.ok = math.max(cur.ok or 0, tonumber(g.ok) or 0)
                cur.best = math.max(cur.best or 0, tonumber(g.best) or 0)
                cur.stability = math.max(cur.stability or 0, tonumber(g.stability) or 0)
                cur.last = now_ts()
                updated = updated + 1
            else
                prov.genomes[id] = {
                    args = args,
                    ok = tonumber(g.ok) or 1,
                    fail = 0,
                    best = tonumber(g.best) or 0,
                    stability = tonumber(g.stability) or 0,
                    last = now_ts(),
                    imported_from = tostring(incoming.provider or "shared"),
                }
                imported = imported + 1
            end
        elseif type(args) == "string" then
            rejected = rejected + 1
        end
    end

    write_json(genomes_path, db)
    genomes_unlock(genomes_path)
    local total = 0
    for _ in pairs(prov.genomes) do total = total + 1 end
    print(json.stringify({ ok = true, imported = imported, updated = updated, rejected = rejected, total = total }))
end

-- ASN из строки провайдера ("AS25490 OJSC ..." -> "AS25490")
local function mode_asn()
    local status_path = arg[2] or "/tmp/blockcheckw_status.json"
    local st = read_json(status_path, true) or {}
    local isp = tostring(st.isp or "")
    local asn = isp:match("(AS%d+)")
    if not asn then
        asn = "AS0"
    end
    print(asn)
end

local function mode_args()
    local genomes_path = arg[2]
    local provider = arg[3] or "default"
    local id = arg[4]
    local db = read_json(genomes_path) or { providers = {} }
    local prov = (db.providers or {})[provider] or { genomes = {} }
    local g = (prov.genomes or {})[id]
    if not g or not g.args then
        for k, v in pairs(prov.genomes or {}) do
            if v and v.args and (v.args == id or hash(v.args) == id) then g = v; break end
        end
    end
    if not g or not g.args then
        for _, sib in ipairs(sibling_providers(db, provider)) do
            local sp = (db.providers or {})[sib] and (db.providers or {})[sib].genomes or {}
            g = sp[id]
            if not g or not g.args then
                for k, v in pairs(sp) do
                    if v and v.args and (v.args == id or hash(v.args) == id) then g = v; break end
                end
            end
            if g and g.args then break end
        end
    end
    if not g or not g.args then
        print(json.stringify({ ok = false, error = "геном не найден" }))
        return
    end
    print(json.stringify({
        ok = true,
        id = id,
        args = g.args,
        ok_count = g.ok or 0,
        fail = g.fail or 0,
        best = g.best or 0,
        stability = effective_stability(g),
        last = g.last or 0,
    }))
end

if mode == "gen" then
    mode_gen()
elseif mode == "update" then
    mode_update()
elseif mode == "provider" then
    mode_provider()
elseif mode == "shortlist" then
    mode_shortlist()
elseif mode == "history" then
    mode_history()
elseif mode == "status" then
    mode_status()
elseif mode == "export" then
    mode_export()
elseif mode == "asn" then
    mode_asn()
elseif mode == "args" then
    mode_args()
elseif mode == "import" then
    mode_import()
else
    print("usage: evolve.lua gen|update|provider|shortlist|history|status|export|import|asn|args ...")
end
