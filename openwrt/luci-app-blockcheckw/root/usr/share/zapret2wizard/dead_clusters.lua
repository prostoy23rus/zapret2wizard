-- dead_clusters.lua: pure helpers for the googlevideo dead-cluster module.
-- No LuCI dependencies: parse hosts from HTML and build nft elements.
local M = {}

local function trim(s)
    return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function is_ipv4(s)
    local a, b, c, d = tostring(s or ""):match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
    if not a then return false end
    for _, n in ipairs({ a, b, c, d }) do
        n = tonumber(n)
        if not n or n > 255 then return false end
    end
    return true
end

-- Google/YouTube ASN15169 IPv4 prefixes (excludes ISP-local GGC caches).
local GOOGLE_IP_PREFIXES = {
    "74.125.", "173.194.", "209.85.", "142.250.", "142.251.",
    "172.217.", "172.253.", "216.58.", "216.239.", "108.177.",
    "64.233.", "66.102.", "66.249.", "72.14.", "192.178.",
}

function M.is_google_ip(ip)
    if not is_ipv4(ip) then return false end
    for _, pfx in ipairs(GOOGLE_IP_PREFIXES) do
        if ip:sub(1, #pfx) == pfx then return true end
    end
    return false
end

function M.cluster_key(host)
    local h = trim(host):lower()
    local sn = h:match("(sn%-[%w%-]+)")
    return sn or h
end

local function is_valid_gv_host(h)
    return h:match("^rr%d+%-%-%-sn%-[%w%-]+%.googlevideo%.com$") ~= nil
        or h:match("^sn%-[%w%-]+%.googlevideo%.com$") ~= nil
        or h:match("^rr%d+%-%-%-sn%-[%w%-]+%.c%.youtube%.com$") ~= nil
        or h:match("^sn%-[%w%-]+%.c%.youtube%.com$") ~= nil
end

-- Filter real Google GGC nodes from (host, ip) pairs, deduplicated by sn-* cluster and IP.
function M.select_google_nodes(pairs_list, max_nodes)
    max_nodes = tonumber(max_nodes) or 5
    if max_nodes < 1 then max_nodes = 1 end
    local seen_cluster, seen_ip, out = {}, {}, {}
    for _, item in ipairs(pairs_list or {}) do
        local h = trim(type(item) == "table" and item.host or ""):lower()
        local ip = trim(type(item) == "table" and item.ip or "")
        if h ~= "" and is_valid_gv_host(h) and M.is_google_ip(ip) then
            local ck = M.cluster_key(h)
            if not seen_cluster[ck] and not seen_ip[ip] then
                seen_cluster[ck] = true
                seen_ip[ip] = true
                out[#out + 1] = { host = h, ip = ip, cluster = ck }
                if #out >= max_nodes then break end
            end
        end
    end
    return out
end

-- YouTube watch HTML -> unique googlevideo / c.youtube sn hosts (rrN---sn-...).
function M.parse_hosts(text)
    local seen, out = {}, {}
    local lower = tostring(text or ""):lower()
    -- Lua patterns cannot make a capture group optional; match a full token
    -- and keep only real sn hosts (rrN---sn-... or sn-...).
    for h in lower:gmatch("([%w%-]+%.googlevideo%.com)") do
        if is_valid_gv_host(h) and not seen[h] then
            seen[h] = true
            out[#out + 1] = h
        end
    end
    for h in lower:gmatch("([%w%-]+%.c%.youtube%.com)") do
        if is_valid_gv_host(h) and not seen[h] then
            seen[h] = true
            out[#out + 1] = h
        end
    end
    return out
end

function M.read_list(path)
    local out, f = {}, io.open(path, "r")
    if not f then return out end
    for line in f:lines() do
        line = trim(line)
        if is_ipv4(line) then out[#out + 1] = line end
    end
    f:close()
    return out
end

function M.read_elements(path)
    local out, f = {}, io.open(path, "r")
    if not f then return out end
    for line in f:lines() do
        line = trim(line)
        local ip, mask = line:match("^(%d+%.%d+%.%d+%.%d+)(/?%d*)$")
        if ip and is_ipv4(ip) and (mask == "" or mask == "/24" or mask == "/32") then
            out[#out + 1] = (mask == "/32") and ip or line
        end
    end
    f:close()
    return out
end

-- Extract stuck IPv4 TCP:443 Google GGC destination IPs from /proc/net/nf_conntrack
-- (or `conntrack -L` output). Captures SYN_SENT / [UNREPLIED] AND post-SYN TLS-blackhole
-- ESTABLISHED / FIN_WAIT / CLOSE_WAIT / LAST_ACK / CLOSE flows when nf_conntrack_acct=1
-- provides packets=/bytes= counters.
function M.parse_conntrack_ggc(text, exclude_ips, max_ips)
    max_ips = tonumber(max_ips) or 32
    if max_ips < 1 then max_ips = 1 end
    local excl = {}
    for _, ip in ipairs(exclude_ips or {}) do
        excl[trim(ip)] = true
    end
    local seen, out = {}, {}
    for line in tostring(text or ""):gmatch("[^\r\n]+") do
        local is_tcp = line:find("tcp", 1, true) ~= nil
        local is_v6 = line:find("ipv6", 1, true) ~= nil
        if is_tcp and not is_v6 and line:find("dport=443", 1, true) then
            local stuck = (line:find("SYN_SENT", 1, true) ~= nil)
                or (line:find("[UNREPLIED]", 1, true) ~= nil)
            if not stuck then
                local is_est = line:find("ESTABLISHED", 1, true) ~= nil
                local is_closing = (line:find("FIN_WAIT", 1, true) ~= nil)
                    or (line:find("CLOSE_WAIT", 1, true) ~= nil)
                    or (line:find("LAST_ACK", 1, true) ~= nil)
                    or (line:find("CLOSE", 1, true) ~= nil)
                if is_est or is_closing then
                    local stats = {}
                    for pkts, bytes in line:gmatch("packets=(%d+)%s+bytes=(%d+)") do
                        stats[#stats + 1] = { pkts = tonumber(pkts) or 0, bytes = tonumber(bytes) or 0 }
                    end
                    if #stats >= 2 then
                        local orig, rep = stats[1], stats[2]
                        if is_est and orig.pkts >= 2 and rep.pkts <= 2 and rep.bytes <= 1600 then
                            stuck = true
                        elseif is_closing and orig.pkts >= 4 and rep.pkts <= 4 and rep.bytes <= 300 then
                            stuck = true
                        end
                    end
                end
            end
            if stuck then
                local dst = line:match("dst=(%d+%.%d+%.%d+%.%d+)")
                if dst and M.is_google_ip(dst) and not excl[dst] and not seen[dst] then
                    seen[dst] = true
                    out[#out + 1] = dst
                    if #out >= max_ips then break end
                end
            end
        end
    end
    return out
end

-- A /24 is blocked only when it has >=2 dead IPs and 0 alive IPs (unless no_collapse is true).
-- All other dead IPs are blocked as /32. Freeze is decided by the caller
-- (this function has no side effects and never invents liveness).
function M.build(dead, alive, max_elements, no_collapse)
    max_elements = tonumber(max_elements) or 512
    local skip_24 = (no_collapse == true or no_collapse == 1 or no_collapse == "1" or no_collapse == "no_collapse")
    local seen_d, dl = {}, {}
    for _, ip in ipairs(dead or {}) do
        if not seen_d[ip] then seen_d[ip] = true; dl[#dl + 1] = ip end
    end
    local seen_a, al = {}, {}
    for _, ip in ipairs(alive or {}) do
        if not seen_a[ip] then seen_a[ip] = true; al[#al + 1] = ip end
    end

    local dead_by24, alive_by24 = {}, {}
    for _, ip in ipairs(dl) do
        local net = ip:match("^(%d+%.%d+%.%d+)%.")
        dead_by24[net] = (dead_by24[net] or 0) + 1
    end
    for _, ip in ipairs(al) do
        local net = ip:match("^(%d+%.%d+%.%d+)%.")
        alive_by24[net] = (alive_by24[net] or 0) + 1
    end

    local subnets, singles = {}, {}
    if not skip_24 then
        for net, count in pairs(dead_by24) do
            if count >= 2 and (alive_by24[net] or 0) == 0 then
                subnets[#subnets + 1] = net .. ".0/24"
            end
        end
        table.sort(subnets)
    end
    for _, ip in ipairs(dl) do
        local net = ip:match("^(%d+%.%d+%.%d+)%.")
        if skip_24 or not (dead_by24[net] >= 2 and (alive_by24[net] or 0) == 0) then
            singles[#singles + 1] = ip
        end
    end
    table.sort(singles)

    local elements, capped = {}, 0
    for _, e in ipairs(subnets) do
        if #elements < max_elements then elements[#elements + 1] = e else capped = 1 end
    end
    for _, e in ipairs(singles) do
        if #elements < max_elements then elements[#elements + 1] = e else capped = 1 end
    end
    return elements, {
        alive = #al, dead = #dl,
        subnets = #subnets, singles = #singles,
        elements = #elements, capped = capped,
    }
end

-- Merge existing nft elements (/24 or /32) with newly discovered dead IPs while
-- dropping any element invalidated by freshly verified alive IPs (and dropping legacy /24 when no_collapse).
function M.merge_elements(existing, add_dead, alive, max_elements, no_collapse)
    max_elements = tonumber(max_elements) or 512
    local skip_24 = (no_collapse == true or no_collapse == 1 or no_collapse == "1" or no_collapse == "no_collapse")
    local alive_set, alive_by24 = {}, {}
    for _, ip in ipairs(alive or {}) do
        if is_ipv4(ip) then
            alive_set[ip] = true
            local net = ip:match("^(%d+%.%d+%.%d+)%.")
            if net then alive_by24[net] = true end
        end
    end
    local kept_subnets, kept_sub_map, dead_singles, seen_d = {}, {}, {}, {}
    for _, e in ipairs(existing or {}) do
        local net = tostring(e):match("^(%d+%.%d+%.%d+)%.0/24$")
        if net then
            if not skip_24 and not alive_by24[net] and not kept_sub_map[net] then
                kept_sub_map[net] = true
                kept_subnets[#kept_subnets + 1] = net .. ".0/24"
            end
        elseif is_ipv4(e) and not alive_set[e] and not seen_d[e] then
            seen_d[e] = true
            dead_singles[#dead_singles + 1] = e
        end
    end
    for _, ip in ipairs(add_dead or {}) do
        if is_ipv4(ip) and not alive_set[ip] and not seen_d[ip] then
            local net = ip:match("^(%d+%.%d+%.%d+)%.")
            if not (net and kept_sub_map[net]) then
                seen_d[ip] = true
                dead_singles[#dead_singles + 1] = ip
            end
        end
    end
    local built, stats = M.build(dead_singles, alive, max_elements, skip_24)
    local merged_subnets, merged_singles = {}, {}
    local sub_seen = {}
    for _, s in ipairs(kept_subnets) do
        sub_seen[s] = true
        merged_subnets[#merged_subnets + 1] = s
    end
    for _, e in ipairs(built) do
        if e:match("/24$") then
            if not sub_seen[e] then
                sub_seen[e] = true
                merged_subnets[#merged_subnets + 1] = e
            end
        else
            local net = e:match("^(%d+%.%d+%.%d+)%.")
            if not (net and sub_seen[net .. ".0/24"]) then
                merged_singles[#merged_singles + 1] = e
            end
        end
    end
    table.sort(merged_subnets)
    table.sort(merged_singles)
    local elements, capped = {}, stats.capped or 0
    for _, e in ipairs(merged_subnets) do
        if #elements < max_elements then elements[#elements + 1] = e else capped = 1 end
    end
    for _, e in ipairs(merged_singles) do
        if #elements < max_elements then elements[#elements + 1] = e else capped = 1 end
    end
    return elements, {
        alive = stats.alive,
        dead = #dead_singles + #kept_subnets,
        subnets = #merged_subnets,
        singles = #merged_singles,
        elements = #elements,
        capped = capped,
    }
end

-- CLI: hosts <html-file> | build <dead-file> <alive-file> [max-elements] | google_nodes <pairs-file> [max]
--      conntrack <file> [exclude-file] [max] | merge <existing-elements> <new-dead> [alive-file] [max]
local mode = arg and arg[1] or ""
if mode == "hosts" then
    local f = io.open(arg[2] or "", "r")
    local text = f and f:read("*a") or ""
    if f then f:close() end
    for _, h in ipairs(M.parse_hosts(text)) do print(h) end
elseif mode == "google_nodes" then
    local pairs_list = {}
    local f = io.open(arg[2] or "", "r")
    if f then
        for line in f:lines() do
            local h, ip = line:match("^%s*(%S+)%s+(%S+)")
            if h and ip then
                pairs_list[#pairs_list + 1] = { host = h, ip = ip }
            end
        end
        f:close()
    end
    local nodes = M.select_google_nodes(pairs_list, arg[3] or 5)
    for _, n in ipairs(nodes) do
        print(n.host .. " " .. n.ip)
    end
elseif mode == "conntrack" then
    local f = io.open(arg[2] or "", "r")
    local text = f and f:read("*a") or ""
    if f then f:close() end
    local excl = (arg[3] and arg[3] ~= "" and arg[3] ~= "-") and M.read_list(arg[3]) or {}
    for _, ip in ipairs(M.parse_conntrack_ggc(text, excl, arg[4] or 32)) do
        print(ip)
    end
elseif mode == "merge" then
    local existing = M.read_elements(arg[2] or "")
    local new_dead = M.read_list(arg[3] or "")
    local alive = (arg[4] and arg[4] ~= "" and arg[4] ~= "-") and M.read_list(arg[4]) or {}
    local elements, s = M.merge_elements(existing, new_dead, alive, arg[5], arg[6])
    print("alive=" .. tostring(s.alive))
    print("dead=" .. tostring(s.dead))
    print("subnets=" .. tostring(s.subnets))
    print("singles=" .. tostring(s.singles))
    print("elements=" .. tostring(s.elements))
    print("capped=" .. tostring(s.capped))
    for _, e in ipairs(elements) do print("element=" .. e) end
elseif mode == "build" then
    local dead = M.read_list(arg[2] or "")
    local alive = M.read_list(arg[3] or "")
    local elements, s = M.build(dead, alive, arg[4], arg[5])
    print("alive=" .. tostring(s.alive))
    print("dead=" .. tostring(s.dead))
    print("subnets=" .. tostring(s.subnets))
    print("singles=" .. tostring(s.singles))
    print("elements=" .. tostring(s.elements))
    print("capped=" .. tostring(s.capped))
    for _, e in ipairs(elements) do print("element=" .. e) end
else
    io.stderr:write("usage: dead_clusters.lua hosts <file> | build <dead> <alive> [max] | google_nodes <pairs> [max] | conntrack <file> [exclude] [max] | merge <existing> <dead> [alive] [max]\n")
    os.exit(1)
end
