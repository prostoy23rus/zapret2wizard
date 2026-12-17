-- service_overlap.lua — Read-only analyzer for overlaps between Zapret2Wizard
-- presets and third-party router services (Podkop, sing-box, Xray, PBR,
-- HomeProxy, Passwall, Mihomo, AdGuardHome, dnsmasq, VPN tunnels, foreign DPI).
-- Pure Lua 5.1+ (no external deps, no bitwise ops, no hex string escapes).

local M = {}

local function trim(s)
    return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function lower(s)
    return trim(s):lower()
end

local function is_ipv4(s)
    local a, b, c, d = tostring(s or ""):match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
    if not a then return false end
    local nums = { tonumber(a), tonumber(b), tonumber(c), tonumber(d) }
    for _, n in ipairs(nums) do
        if not n or n > 255 then return false end
    end
    return true
end

local function is_fakeip(ip)
    local a, b = tostring(ip or ""):match("^(%d+)%.(%d+)%.%d+%.%d+$")
    a, b = tonumber(a), tonumber(b)
    if not a or not b then return false end
    -- RFC 2544 / sing-box / Mihomo / Clash default Fake-IP range 198.18.0.0/15
    return a == 198 and (b == 18 or b == 19)
end

local function is_sinkhole_ip(ip)
    return ip == "0.0.0.0" or ip == "127.0.0.1" or ip == "::" or ip == "::1"
end

local function json_esc(s)
    return (tostring(s or "")
        :gsub("\\", "\\\\")
        :gsub('"', '\\"')
        :gsub("\r", "\\r")
        :gsub("\n", "\\n")
        :gsub("\t", "\\t"))
end

local function is_array(t)
    if type(t) ~= "table" then return false end
    local n = 0
    for k, _ in pairs(t) do
        if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then return false end
        if k > n then n = k end
    end
    return n == #t
end

function M.to_json(v)
    local tv = type(v)
    if tv == "nil" then return "null"
    elseif tv == "boolean" then return v and "true" or "false"
    elseif tv == "number" then
        if v ~= v or v == math.huge or v == -math.huge then return "0" end
        return tostring(v)
    elseif tv == "string" then
        return '"' .. json_esc(v) .. '"'
    elseif tv == "table" then
        if is_array(v) then
            local parts = {}
            for i = 1, #v do parts[#parts + 1] = M.to_json(v[i]) end
            return "[" .. table.concat(parts, ",") .. "]"
        else
            local keys = {}
            for k, _ in pairs(v) do keys[#keys + 1] = tostring(k) end
            table.sort(keys)
            local parts = {}
            for _, k in ipairs(keys) do
                parts[#parts + 1] = '"' .. json_esc(k) .. '":' .. M.to_json(v[k])
            end
            return "{" .. table.concat(parts, ",") .. "}"
        end
    end
    return "null"
end

local function read_file(path, limit)
    local f = io.open(path or "", "r")
    if not f then return "" end
    local data = f:read(limit or 524288) or ""
    f:close()
    return data
end

local function detect_service_from_target(target)
    local tl = lower(target)
    if tl:find("zapret2wizard", 1, true) or tl:find("dead_ggc", 1, true) or tl:find("bcw_", 1, true) then
        return nil -- our own service, ignore
    end
    if tl:find("podkop", 1, true) then return "Podkop" end
    if tl:find("homeproxy", 1, true) then return "HomeProxy" end
    if tl:find("passwall", 1, true) then return "Passwall" end
    if tl:find("mihomo", 1, true) or tl:find("clash", 1, true) then return "Mihomo/Clash" end
    if tl:find("sing", 1, true) then return "sing-box" end
    if tl:find("pbr", 1, true) or tl:find("vpn", 1, true) then return "PBR/VPN" end
    if tl:find("xray", 1, true) then return "Xray" end
    if tl:find("adguard", 1, true) then return "AdGuardHome" end
    if tl:find("zapret", 1, true) then return "zapret (чужой)" end
    if tl:find("127%.0%.0%.1") or tl:find("0%.0%.0%.0") then return "dnsmasq/DNS-фильтр" end
    return "стороннее правило"
end

-- Parse dnsmasq directives: nftset=/d1/d2/target, ipset=/d1/target,
-- server=/d1/ip, address=/d1/0.0.0.0
function M.parse_dnsmasq_rules(text)
    local rules = {}
    for line in tostring(text or ""):gmatch("[^\r\n]+") do
        local s = trim(line)
        if s ~= "" and s:sub(1, 1) ~= "#" then
            local kind, rest = s:match("^([a-z]+)=/(.+)$")
            if kind and (kind == "nftset" or kind == "ipset" or kind == "server" or kind == "address") then
                local parts = {}
                for p in (rest .. "/"):gmatch("([^/]*)/") do
                    parts[#parts + 1] = p
                end
                if #parts >= 2 then
                    local target = trim(parts[#parts])
                    local svc = detect_service_from_target(target)
                    if svc then
                        local is_block = (kind == "address") and (target == "" or target == "#" or is_sinkhole_ip(target) or is_fakeip(target))
                        if kind ~= "address" or is_block then
                            for i = 1, #parts - 1 do
                                local dom = lower(parts[i]):gsub("^%.", "")
                                if dom ~= "" and dom:find(".", 1, true) then
                                    rules[#rules + 1] = {
                                        domain = dom,
                                        kind = kind,
                                        target = target,
                                        service = svc,
                                    }
                                end
                            end
                        end
                    end
                end
            end
        end
    end
    return rules
end

-- Parse read-only proxy configs (podkop / sing-box / pbr / homeproxy) for broad
-- service/geosite/domain hints that may silently capture preset subdomains.
local SERVICE_KEYWORD_DOMAINS = {
    google = { "googleapis.com", "google.com", "gstatic.com", "ggpht.com", "googleusercontent.com", "gvt1.com" },
    youtube = { "youtube.com", "youtu.be", "googlevideo.com", "ytimg.com", "youtubei.googleapis.com" },
    discord = { "discord.com", "discord.gg", "discordapp.com", "discordapp.net" },
    instagram = { "instagram.com", "cdninstagram.com" },
    meta = { "instagram.com", "cdninstagram.com", "facebook.com" },
    twitter = { "x.com", "twitter.com", "twimg.com" },
    twitch = { "twitch.tv", "jtvnw.net" },
}

function M.parse_proxy_config_hints(service_name, text)
    local hints, seen = {}, {}
    local function add(dom, rule_desc)
        dom = lower(dom):gsub("^%.", "")
        if dom == "" or not dom:find(".", 1, true) then return end
        local key = dom .. "|" .. service_name
        if not seen[key] then
            seen[key] = true
            hints[#hints + 1] = { domain = dom, service = service_name, rule = rule_desc }
        end
    end
    local tl = tostring(text or ""):lower()
    -- Check geosite / community_lists / service keywords
    for kw, doms in pairs(SERVICE_KEYWORD_DOMAINS) do
        if tl:find("geosite:" .. kw, 1, true)
            or tl:find("geosite%-" .. kw)
            or tl:find("'" .. kw .. "'", 1, true)
            or tl:find('"' .. kw .. '"', 1, true)
            or tl:find("community_lists.*" .. kw) then
            for _, d in ipairs(doms) do
                add(d, "список " .. kw)
            end
        end
    end
    -- Explicit domain names mentioned in config (including custom lists like Steer's googleapis.com)
    for dom in tl:gmatch("([a-z0-9][a-z0-9%-%.]+%.[a-z][a-z]+)") do
        if dom:find("youtube", 1, true) or dom:find("googleapis", 1, true) or dom:find("googlevideo", 1, true)
            or dom:find("ytimg", 1, true) or dom:find("ggpht", 1, true)
            or dom:find("googleusercontent", 1, true) or dom == "gvt1.com"
            or dom:find("discord", 1, true) or dom:find("instagram", 1, true) or dom:find("twimg", 1, true)
            or dom:find("twitch", 1, true) or dom == "x.com" or dom == "google.com" then
            add(dom, "домен " .. dom)
        end
    end
    return hints
end

local function domain_matches_suffix(domain, suffix)
    domain = lower(domain)
    suffix = lower(suffix)
    if domain == suffix then return true end
    local tail = "." .. suffix
    return #domain > #tail and domain:sub(-#tail) == tail
end

function M.match_domain_rule(domain, dnsmasq_rules, proxy_hints)
    local best_dns, best_proxy = nil, nil
    for _, r in ipairs(dnsmasq_rules or {}) do
        if domain_matches_suffix(domain, r.domain) then
            if not best_dns or #r.domain > #best_dns.domain then
                best_dns = r
            end
        end
    end
    for _, h in ipairs(proxy_hints or {}) do
        if domain_matches_suffix(domain, h.domain) then
            if not best_proxy or #h.domain > #best_proxy.domain then
                best_proxy = h
            end
        end
    end
    return best_dns, best_proxy
end

local function is_tunnel_dev(dev, wan_dev)
    dev = trim(dev)
    wan_dev = trim(wan_dev)
    if dev == "" then return false end
    if wan_dev ~= "" and dev == wan_dev then return false end
    local dl = dev:lower()
    if dl == "lo" or dl:match("^br%-") then return false end
    if dl:match("^tun") or dl:match("^sing") or dl:match("^wg") or dl:match("^awg")
        or dl:match("^utun") or dl:match("^tailscale") or dl:match("^xray")
        or dl:match("^mihomo") or dl:match("^clash") or dl:match("^nebula")
        or dl:match("^zt") or dl:match("^ovpn") then
        return true
    end
    return (wan_dev ~= "" and dev ~= wan_dev)
end

-- Classify a single probed domain.
function M.classify_domain(p, wan_dev, dnsmasq_rules, proxy_hints)
    local domain = lower(p.domain)
    local ip = trim(p.ip)
    local route_dev = trim(p.route_dev)
    local http_code = trim(p.http_code)
    local conn_ms = tonumber(p.conn_ms) or 0
    local tls_ms = tonumber(p.tls_ms) or 0
    local web_gl = trim(p.geo_web_gl):upper()
    local api_gl = trim(p.geo_api_gl):upper()
    local geo_mismatch = (web_gl ~= "" and api_gl ~= "" and web_gl ~= api_gl)

    local dns_hit, cfg_hit = M.match_domain_rule(domain, dnsmasq_rules, proxy_hints)
    local matched_service = (dns_hit and dns_hit.service) or (cfg_hit and cfg_hit.service) or ""
    local matched_rule = (dns_hit and (dns_hit.kind .. "=" .. dns_hit.domain))
        or (cfg_hit and cfg_hit.rule) or ""

    local status = "direct"
    local via = "напрямую (Zapret2Wizard)"
    local detail = ""

    if is_fakeip(ip) then
        status = "fakeip"
        via = (matched_service ~= "" and matched_service or "Fake-IP прокси") .. " (" .. ip .. ")"
        detail = "DNS отдаёт Fake-IP из 198.18.0.0/15 — трафик забирает локальный прокси, мимо Zapret2Wizard"
    elseif ip == "" or is_sinkhole_ip(ip) or (dns_hit and dns_hit.kind == "address") then
        status = "dns_blocked"
        via = (matched_service ~= "" and matched_service or "DNS-фильтр") .. (ip ~= "" and (" (" .. ip .. ")") or " (NXDOMAIN)")
        detail = "домен блокируется или подменяется DNS-фильтром"
    elseif is_tunnel_dev(route_dev, wan_dev) then
        status = "tunnel"
        via = (matched_service ~= "" and (matched_service .. " · ") or "") .. "туннель " .. route_dev
        detail = "маршрут уходит в интерфейс " .. route_dev .. " вместо WAN " .. (wan_dev ~= "" and wan_dev or "default")
    elseif conn_ms > 0 and conn_ms <= 25 and tls_ms >= 150 then
        status = "proxy"
        via = (matched_service ~= "" and (matched_service .. " · ") or "") .. "прокси TPROXY"
        detail = string.format("TCP %d мс / TLS %d мс — сокет принял локальный прокси", conn_ms, tls_ms)
        if geo_mismatch then
            detail = detail .. string.format("; регион %s ≠ %s", api_gl, web_gl)
        end
    elseif geo_mismatch then
        status = "proxy"
        via = (matched_service ~= "" and (matched_service .. " · ") or "") .. "прокси (" .. api_gl .. " ≠ " .. web_gl .. ")"
        detail = string.format("регион API %s отличается от веб %s — признак стороннего туннеля", api_gl, web_gl)
    elseif dns_hit and (dns_hit.kind == "nftset" or dns_hit.kind == "ipset") then
        status = "proxy"
        via = dns_hit.service .. " (" .. dns_hit.kind .. ")"
        detail = "правило dnsmasq " .. dns_hit.kind .. "=/" .. dns_hit.domain .. "/" .. dns_hit.target
    elseif cfg_hit and cfg_hit.service == "Steer" and not (p.proxy_excluded == true) then
        status = "proxy"
        via = cfg_hit.service .. " (" .. cfg_hit.rule .. ")"
        detail = "домен попадает в активный список прокси/маршрутизации " .. cfg_hit.service .. " (" .. cfg_hit.rule .. ")"
    else
        status = "direct"
        via = "напрямую (Zapret2Wizard)"
        if http_code ~= "" and http_code ~= "000" then
            detail = string.format("HTTP %s · TCP %d мс / TLS %d мс", http_code, conn_ms, tls_ms)
        elseif http_code == "000" then
            detail = "нет ответа (возможна блокировка провайдера или выключен пресет)"
        end
    end

    return {
        domain = domain,
        ip = ip,
        route_dev = route_dev,
        http_code = http_code,
        conn_ms = conn_ms,
        tls_ms = tls_ms,
        status = status,
        via = via,
        detail = detail,
        service = matched_service,
        rule = matched_rule,
        geo_api_gl = api_gl,
        geo_web_gl = web_gl,
        geo_mismatch = geo_mismatch,
    }
end

-- Aggregate domain results into a preset-level verdict and exclusion list.
function M.summarize_preset(preset_id, preset_name, enabled, domains)
    local n_direct, n_proxy, n_dns = 0, 0, 0
    local bad_domains, all_domains = {}, {}
    local services_map, services_list = {}, {}
    local geo_note = ""

    for _, d in ipairs(domains or {}) do
        all_domains[#all_domains + 1] = d.domain
        if d.status == "direct" then
            n_direct = n_direct + 1
        elseif d.status == "proxy" or d.status == "tunnel" or d.status == "fakeip" then
            n_proxy = n_proxy + 1
            bad_domains[#bad_domains + 1] = d.domain
            if d.service and d.service ~= "" and not services_map[d.service] then
                services_map[d.service] = true
                services_list[#services_list + 1] = d.service
            end
            if d.geo_mismatch and geo_note == "" then
                geo_note = string.format("регион %s ≠ %s (может вызывать рекламу и зарубежные GGC)", d.geo_api_gl, d.geo_web_gl)
            end
        elseif d.status == "dns_blocked" then
            n_dns = n_dns + 1
            bad_domains[#bad_domains + 1] = d.domain
            if d.service and d.service ~= "" and not services_map[d.service] then
                services_map[d.service] = true
                services_list[#services_list + 1] = d.service
            end
        end
    end

    local status = "clean"
    local status_label = "чисто"
    local advice = "Все ключевые домены идут напрямую через Zapret2Wizard."
    local exclude = {}

    if n_proxy > 0 and n_direct > 0 then
        status = "partial_conflict"
        status_label = string.format("частичный конфликт (%d из %d в прокси)", n_proxy, #domains)
        local svc_str = (#services_list > 0) and (" (" .. table.concat(services_list, ", ") .. ")") or ""
        advice = "Часть доменов пресета перехватывается сторонним прокси/туннелем" .. svc_str ..
            ", а часть идёт напрямую через Zapret2Wizard" ..
            (geo_note ~= "" and (" — " .. geo_note) or " — это ломает сессию, CDN или медиапотоки") ..
            ". Исключите указанные домены из прокси."
        for _, dom in ipairs(bad_domains) do exclude[#exclude + 1] = dom end
        -- For YouTube partial conflict, also suggest sibling API/CDN roots so nothing leaks.
        if preset_id == "preset_youtube" then
            local extra = { "youtubei.googleapis.com", "youtube.googleapis.com", "jnn-pa.googleapis.com", "youtube.com", "googlevideo.com", "ytimg.com", "ggpht.com" }
            local seen_e = {}
            for _, x in ipairs(exclude) do seen_e[x] = true end
            for _, x in ipairs(extra) do
                if not seen_e[x] then seen_e[x] = true; exclude[#exclude + 1] = x end
            end
        end
    elseif n_dns > 0 then
        status = "dns_issue"
        status_label = string.format("DNS-блокировка (%d из %d)", n_dns, #domains)
        advice = "Часть доменов режется DNS-фильтром (AdGuardHome / dnsmasq) — добавьте их в белый список DNS."
        for _, dom in ipairs(bad_domains) do exclude[#exclude + 1] = dom end
    elseif n_proxy > 0 and n_direct == 0 then
        status = "full_tunnel"
        local svc_str = (#services_list > 0) and table.concat(services_list, ", ") or "туннель/прокси"
        status_label = "полностью в туннеле (" .. svc_str .. ")"
        advice = "Весь пресет целиком идёт через сторонний туннель — Zapret2Wizard для него не задействован. Можно отключить этот пресет в Zapret2Wizard или исключить его домены из туннеля."
        for _, dom in ipairs(all_domains) do exclude[#exclude + 1] = dom end
    end

    return {
        id = preset_id,
        name = preset_name,
        enabled = (enabled == true),
        status = status,
        status_label = status_label,
        direct_count = n_direct,
        proxy_count = n_proxy,
        dns_count = n_dns,
        total_domains = #(domains or {}),
        services = services_list,
        advice = advice,
        exclude_domains = exclude,
        domains = domains or {},
    }
end

function M.analyze_tsv(path)
    local raw = read_file(path, 1048576)
    local wan_dev = ""
    local detected_services, seen_svc = {}, {}
    local dnsmasq_rules, proxy_hints, proxy_excludes = {}, {}, {}
    local preset_order, presets_meta, probes_by_preset = {}, {}, {}

    for line in raw:gmatch("[^\r\n]+") do
        local cols = {}
        for part in (line .. "|"):gmatch("([^|]*)|") do
            cols[#cols + 1] = part
        end
        local tag = cols[1]
        if tag == "WAN" then
            wan_dev = trim(cols[2])
        elseif tag == "SERVICE" then
            local name, kind, detail = trim(cols[2]), trim(cols[3]), trim(cols[4])
            if name ~= "" and not seen_svc[name] then
                seen_svc[name] = true
                detected_services[#detected_services + 1] = { name = name, kind = kind, detail = detail }
            end
        elseif tag == "DNSMASQ_FILE" then
            local txt = read_file(trim(cols[2]), 524288)
            for _, r in ipairs(M.parse_dnsmasq_rules(txt)) do
                dnsmasq_rules[#dnsmasq_rules + 1] = r
            end
        elseif tag == "PROXY_CFG" then
            local svc, fpath = trim(cols[2]), trim(cols[3])
            local txt = read_file(fpath, 262144)
            for _, h in ipairs(M.parse_proxy_config_hints(svc, txt)) do
                proxy_hints[#proxy_hints + 1] = h
            end
        elseif tag == "PROXY_EXCL" then
            local fpath = trim(cols[2])
            local txt = read_file(fpath, 131072)
            for line in txt:gmatch("[^\r\n]+") do
                local ed = lower(line):gsub("^%.", "")
                if ed ~= "" and ed:sub(1, 1) ~= "#" and ed:find(".", 1, true) then
                    proxy_excludes[#proxy_excludes + 1] = ed
                end
            end
        elseif tag == "PRESET" then
            local pid, pname, pen = trim(cols[2]), trim(cols[3]), trim(cols[4])
            if pid ~= "" and not presets_meta[pid] then
                preset_order[#preset_order + 1] = pid
                presets_meta[pid] = { id = pid, name = pname ~= "" and pname or pid, enabled = (pen == "1") }
                probes_by_preset[pid] = {}
            end
        elseif tag == "PROBE" then
            local pid = trim(cols[2])
            if pid ~= "" and probes_by_preset[pid] then
                probes_by_preset[pid][#probes_by_preset[pid] + 1] = {
                    domain = cols[3] or "",
                    ip = cols[4] or "",
                    route_dev = cols[5] or "",
                    http_code = cols[6] or "",
                    conn_ms = tonumber(cols[7]) or 0,
                    tls_ms = tonumber(cols[8]) or 0,
                    geo_web_gl = cols[9] or "",
                    geo_api_gl = cols[10] or "",
                }
            end
        end
    end

    local function is_proxy_excluded(dom)
        for _, ex in ipairs(proxy_excludes) do
            if domain_matches_suffix(dom, ex) then return true end
        end
        return false
    end

    local preset_results = {}
    local by_target = {}
    local c_conflict, c_dns, c_tunnel, c_clean = 0, 0, 0, 0
    for _, pid in ipairs(preset_order) do
        local meta = presets_meta[pid]
        local classified = {}
        for _, pr in ipairs(probes_by_preset[pid] or {}) do
            pr.proxy_excluded = is_proxy_excluded(pr.domain)
            classified[#classified + 1] = M.classify_domain(pr, wan_dev, dnsmasq_rules, proxy_hints)
        end
        local res = M.summarize_preset(pid, meta.name, meta.enabled, classified)
        preset_results[#preset_results + 1] = res
        by_target[pid] = {
            status = res.status,
            status_label = res.status_label,
            proxy_count = res.proxy_count,
            dns_count = res.dns_count,
        }
        if res.status == "partial_conflict" then c_conflict = c_conflict + 1
        elseif res.status == "dns_issue" then c_dns = c_dns + 1
        elseif res.status == "full_tunnel" then c_tunnel = c_tunnel + 1
        else c_clean = c_clean + 1 end
    end

    return {
        ok = true,
        checked_at = os.time(),
        wan_dev = wan_dev,
        detected_services = detected_services,
        dnsmasq_rules_count = #dnsmasq_rules,
        summary = {
            total_presets = #preset_results,
            conflicts = c_conflict,
            dns_issues = c_dns,
            full_tunnel = c_tunnel,
            clean = c_clean,
            by_target = by_target,
        },
        presets = preset_results,
    }
end

local mode = arg and arg[1] or ""
if mode == "analyze" then
    local res = M.analyze_tsv(arg[2] or "")
    print(M.to_json(res))
elseif mode == "dnsmasq" then
    local txt = read_file(arg[2] or "", 524288)
    print(M.to_json(M.parse_dnsmasq_rules(txt)))
elseif mode ~= "" then
    io.stderr:write("usage: service_overlap.lua analyze <input.tsv> | dnsmasq <file>\n")
    os.exit(1)
end

return M
