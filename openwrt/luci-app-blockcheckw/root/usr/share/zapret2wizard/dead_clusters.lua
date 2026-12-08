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

-- YouTube watch HTML -> unique googlevideo sn hosts (rrN---sn-...).
function M.parse_hosts(text)
    local seen, out = {}, {}
    -- Lua patterns cannot make a capture group optional; match a full token
    -- and keep only real sn hosts (rrN---sn-... or sn-...).
    for h in tostring(text or ""):lower():gmatch("([%w%-]+%.googlevideo%.com)") do
        if (h:match("^rr%d+%-%-%-sn%-[%w%-]+%.googlevideo%.com$") or h:match("^sn%-[%w%-]+%.googlevideo%.com$")) and not seen[h] then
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

-- A /24 is blocked only when it has >=2 dead IPs and 0 alive IPs.
-- All other dead IPs are blocked as /32. Freeze is decided by the caller
-- (this function has no side effects and never invents liveness).
function M.build(dead, alive, max_elements)
    max_elements = tonumber(max_elements) or 512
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
    for net, count in pairs(dead_by24) do
        if count >= 2 and (alive_by24[net] or 0) == 0 then
            subnets[#subnets + 1] = net .. ".0/24"
        end
    end
    table.sort(subnets)
    for _, ip in ipairs(dl) do
        local net = ip:match("^(%d+%.%d+%.%d+)%.")
        if not (dead_by24[net] >= 2 and (alive_by24[net] or 0) == 0) then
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

-- CLI: hosts <html-file> | build <dead-file> <alive-file> [max-elements] | google_nodes <pairs-file> [max]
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
elseif mode == "build" then
    local dead = M.read_list(arg[2] or "")
    local alive = M.read_list(arg[3] or "")
    local elements, s = M.build(dead, alive, arg[4])
    print("alive=" .. tostring(s.alive))
    print("dead=" .. tostring(s.dead))
    print("subnets=" .. tostring(s.subnets))
    print("singles=" .. tostring(s.singles))
    print("elements=" .. tostring(s.elements))
    print("capped=" .. tostring(s.capped))
    for _, e in ipairs(elements) do print("element=" .. e) end
else
    io.stderr:write("usage: dead_clusters.lua hosts <file> | build <dead> <alive> [max] | google_nodes <pairs> [max]\n")
    os.exit(1)
end
