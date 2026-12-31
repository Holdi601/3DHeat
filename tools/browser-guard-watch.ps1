# The memory watchdog of browser-guard.mjs on Windows: finds the program the script HEAT3D_GUARD_PARENT started with
# HEAT3D_GUARD_MARK on its command line, adds up what it and every process under it hold (its pages, its graphics
# process), and past HEAT3D_GUARD_LIMIT bytes ends those and nothing else. Says HELD <bytes> <processes> at each look,
# ENDED <bytes>, or GONE when the program is no longer there. Ends by itself.
# With HEAT3D_GUARD_PORT instead of the mark (the app's window, whose DevTools port that is): the program the script
# started that the port's owner belongs to; NOTOURS when it is somebody else's, which is left alone.
# A graphics process that draws with the processor instead of the graphics card takes ten cores, and Chrome puts it above
# everything else on the PC: tests beside it ran into their time limits. It gets what the others leave.
$ErrorActionPreference = 'SilentlyContinue'
$parent = [int]$env:HEAT3D_GUARD_PARENT
$mark = $env:HEAT3D_GUARD_MARK
$limit = [double]$env:HEAT3D_GUARD_LIMIT
$port = [int]$env:HEAT3D_GUARD_PORT
$every = [int]$env:HEAT3D_GUARD_EVERY
# A PC too busy to let the watchdog look is the PC it is for.
(Get-Process -Id $PID).PriorityClass = 'AboveNormal'
$known = @{} # process id -> when it was started: Windows gives an id again to another program
while ($true) {
  if ($known.Count -eq 0 -and $port) {
    $by = @{}
    foreach ($p in Get-CimInstance -Query 'SELECT ProcessId, ParentProcessId, CreationDate FROM Win32_Process') { $by[[int]$p.ProcessId] = $p }
    $id = [int](Get-NetTCPConnection -State Listen -LocalPort $port | Select-Object -First 1).OwningProcess
    for ($i = 0; $id -and $by.ContainsKey($id) -and $i -lt 32; $i++) {
      if ([int]$by[$id].ParentProcessId -eq $parent) { $known[$id] = $by[$id].CreationDate; break }
      $id = [int]$by[$id].ParentProcessId
    }
    if ($known.Count -eq 0) { [Console]::WriteLine('NOTOURS'); exit 0 }
  }
  if ($known.Count -eq 0) {
    foreach ($p in Get-CimInstance -Query "SELECT ProcessId, CreationDate, CommandLine FROM Win32_Process WHERE ParentProcessId = $parent") {
      if ($p.ProcessId -ne $PID -and $p.CommandLine -and $p.CommandLine.Contains($mark)) { $known[[int]$p.ProcessId] = $p.CreationDate }
    }
    if ($known.Count -eq 0 -and -not (Get-Process -Id $parent)) { exit 0 }
  }
  if ($known.Count -gt 0) {
    $all = @(Get-CimInstance -Query 'SELECT ProcessId, ParentProcessId, CreationDate, PrivatePageCount FROM Win32_Process')
    if ($all.Count -gt 0) {
      $kids = @{}
      $queue = New-Object System.Collections.Queue
      foreach ($p in $all) {
        $up = [int]$p.ParentProcessId
        if (-not $kids.ContainsKey($up)) { $kids[$up] = New-Object System.Collections.ArrayList }
        [void]$kids[$up].Add($p)
        if ($known.ContainsKey([int]$p.ProcessId) -and $known[[int]$p.ProcessId] -eq $p.CreationDate) { $queue.Enqueue($p) }
      }
      $tree = @{}
      $bytes = [double]0
      while ($queue.Count -gt 0) {
        $p = $queue.Dequeue()
        $id = [int]$p.ProcessId
        if ($tree.ContainsKey($id)) { continue }
        $tree[$id] = $p.CreationDate
        $bytes += $p.PrivatePageCount
        # Started after it: a child from before belongs to an older program with the same id.
        if ($kids.ContainsKey($id)) { foreach ($k in $kids[$id]) { if ($k.CreationDate -ge $p.CreationDate) { $queue.Enqueue($k) } } }
      }
      if ($tree.Count -eq 0) { [Console]::WriteLine('GONE'); exit 0 }
      $known = $tree
      foreach ($id in @($tree.Keys)) {
        $p = Get-Process -Id $id
        if ($p.PriorityClass -in 'AboveNormal', 'High' -and (Get-CimInstance -Query "SELECT CommandLine FROM Win32_Process WHERE ProcessId = $id").CommandLine -like '*--use-angle=swiftshader*') { $p.PriorityClass = 'BelowNormal' }
      }
      [Console]::WriteLine("HELD $([long]$bytes) $($tree.Count)")
      if ($bytes -gt $limit) {
        # Said first: the script learns why before its browser is gone.
        [Console]::WriteLine("ENDED $([long]$bytes)")
        foreach ($id in @($tree.Keys)) {
          $p = Get-Process -Id $id
          if ($p) { $p.Kill() }
        }
        exit 0
      }
    }
  }
  Start-Sleep -Milliseconds $every
}
