param([int]$AppProcessId, [string]$FilePath, [switch]$Cancel)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class NativeDialogTest {
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")]
  public static extern IntPtr SetText(IntPtr window, uint message, IntPtr wparam, string text);
  [DllImport("user32.dll", EntryPoint="SendMessageW")]
  public static extern IntPtr Click(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")]
  public static extern IntPtr ReadText(IntPtr window, uint message, IntPtr count, StringBuilder text);
  [DllImport("user32.dll")]
  public static extern bool PostMessageW(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr window);
}
'@
$processCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $AppProcessId)
$dialogClass = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')
$dialogCondition = New-Object System.Windows.Automation.AndCondition($processCondition, $dialogClass)
$deadline = [DateTime]::UtcNow.AddSeconds(30)
$dialogElement = $null
while ([DateTime]::UtcNow -lt $deadline -and -not $dialogElement) {
  $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $processCondition)
  foreach ($windowElement in $windows) {
    if ($windowElement.Current.ClassName -eq '#32770') { $dialogElement = $windowElement; break }
    $dialogElement = $windowElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $dialogCondition)
    if ($dialogElement) { break }
  }
  if (-not $dialogElement) { Start-Sleep -Milliseconds 100 }
}
if (-not $dialogElement) { throw 'No native dialog belonging to the test application appeared.' }
$idProperty = [System.Windows.Automation.AutomationElement]::AutomationIdProperty
$buttonCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Button')
if ($Cancel) {
  $cancelCondition = New-Object System.Windows.Automation.PropertyCondition($idProperty, '2')
  $matchCondition = New-Object System.Windows.Automation.AndCondition($cancelCondition, $buttonCondition)
  $buttonElement = $dialogElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $matchCondition)
} else {
  $editCondition = New-Object System.Windows.Automation.PropertyCondition($idProperty, '1001')
  $editType = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Edit')
  $matchCondition = New-Object System.Windows.Automation.AndCondition($editCondition, $editType)
  $editElement = $null
  while ([DateTime]::UtcNow -lt $deadline -and -not $editElement) {
    $editElement = $dialogElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $matchCondition)
    if (-not $editElement) { Start-Sleep -Milliseconds 100 }
  }
  if (-not $editElement) {
    $all = $dialogElement.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($item in $all) { Write-Output ($item.Current.AutomationId + ' | ' + $item.Current.ClassName + ' | ' + $item.Current.ControlType.ProgrammaticName) }
    throw 'File name field not found in the test dialog.'
  }
  $editHandle = [IntPtr]$editElement.Current.NativeWindowHandle
  [uint32]$ownerProcess = 0
  [void][NativeDialogTest]::GetWindowThreadProcessId($editHandle, [ref]$ownerProcess)
  if ($ownerProcess -ne $AppProcessId) { throw 'Refusing to edit another application window.' }
  Start-Sleep -Milliseconds 1000
  [void][NativeDialogTest]::SetText($editHandle, 12, [IntPtr]::Zero, $FilePath)
  $textBuffer = New-Object System.Text.StringBuilder(32768)
  [void][NativeDialogTest]::ReadText($editHandle, 13, [IntPtr]32768, $textBuffer)
  if ($textBuffer.ToString() -ne $FilePath) { throw 'Native file name did not accept the test destination.' }
  $saveCondition = New-Object System.Windows.Automation.PropertyCondition($idProperty, '1')
  $matchCondition = New-Object System.Windows.Automation.AndCondition($saveCondition, $buttonCondition)
  $buttonElement = $dialogElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $matchCondition)
}
if (-not $buttonElement) { throw 'Native dialog action button not found.' }
$buttonHandle = [IntPtr]$buttonElement.Current.NativeWindowHandle
[uint32]$buttonOwner = 0
[void][NativeDialogTest]::GetWindowThreadProcessId($buttonHandle, [ref]$buttonOwner)
if ($buttonOwner -ne $AppProcessId) { throw 'Refusing to click another application window.' }
[void][NativeDialogTest]::PostMessageW($buttonHandle, 245, [IntPtr]::Zero, [IntPtr]::Zero)
$dialogHandle = [IntPtr]$dialogElement.Current.NativeWindowHandle
$finishDeadline = [DateTime]::UtcNow.AddSeconds(10)
while ([NativeDialogTest]::IsWindow($dialogHandle) -and [DateTime]::UtcNow -lt $finishDeadline) { Start-Sleep -Milliseconds 100 }
if ([NativeDialogTest]::IsWindow($dialogHandle)) { throw 'The native dialog did not accept the requested action.' }
