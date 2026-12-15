param([ValidateSet('configure','inspect','run')][string]$Action,[ValidateRange(1,65535)][int]$Port,[ValidateSet('理智作战','剩余理智','更新数据')][string]$Task)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$maa=@(Get-Process -Name MAA,MaaAssistantArknights -ErrorAction SilentlyContinue)
if(!$maa.Count){exit 10}
if($maa.Count -ne 1 -or !$maa[0].MainWindowHandle){exit 13}
$w=[Windows.Automation.AutomationElement]::FromHandle($maa[0].MainWindowHandle)
$scope=[Windows.Automation.TreeScope]::Descendants
$name=[Windows.Automation.AutomationElement]::NameProperty
$type=[Windows.Automation.AutomationElement]::ControlTypeProperty
$id=[Windows.Automation.AutomationElement]::AutomationIdProperty
$walker=[Windows.Automation.TreeWalker]::ControlViewWalker
function Find($root,$prop,$v){$root.FindFirst($scope,[Windows.Automation.PropertyCondition]::new($prop,$v))}
function Tab($model){
 $t=Find $w $name "MaaWpfGui.ViewModels.UI.$model"
 $t.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
 Start-Sleep -Milliseconds 300
}
function InvokeItem($el){$el.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()}
try{
 if($Action -eq 'configure'){
  Tab SettingsViewModel
  $advanced=Find $w $name '显示高级设置'
  if($advanced){InvokeItem ($walker.GetParent($advanced));Start-Sleep -Milliseconds 300}
  $groups=$w.FindAll($scope,[Windows.Automation.PropertyCondition]::new($type,[Windows.Automation.ControlType]::Group))
  $group=$groups|Where-Object {$_.Current.Name -like '*远程控制*'}|Select-Object -First 1
  if(!$group){exit 14}
  $expand=$group.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
  if($expand.Current.ExpandCollapseState -eq 'Collapsed'){$expand.Expand();Start-Sleep -Milliseconds 300}
  if(!(Find $group $name '获取任务端点') -or !(Find $group $name '汇报任务端点')){exit 15}
  $fields=$group.FindAll($scope,[Windows.Automation.PropertyCondition]::new($type,[Windows.Automation.ControlType]::Edit))
  if($fields.Count -lt 3){exit 15}
  foreach($pair in @(@(1,'report'),@(0,'poll'))){
   $edit=$fields[$pair[0]]
   $value=$edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
   $url="http://127.0.0.1:$Port/maa/"+$pair[1]
   if($value.Current.Value -ne $url){$edit.SetFocus();$value.SetValue($url);$fields[2].SetFocus()}
  }
  if($advanced){$hide=Find $w $name '隐藏高级设置';if($hide){InvokeItem ($walker.GetParent($hide))}}
  Tab TaskQueueViewModel
 }else{
  Tab TaskQueueViewModel
  $list=Find $w $id 'TaskList'
  $rows=$list.FindAll($scope,[Windows.Automation.PropertyCondition]::new($type,[Windows.Automation.ControlType]::ListItem))
  $row=@($rows|Where-Object {Find $_ $name $Task})
  if($row.Count -ne 1){exit 11}
  $gear=Find $row[0] $id 'TaskSettingRadioButton'
  if(!$gear.Current.IsEnabled){exit 12}
  $gear.SetFocus()
  Add-Type -AssemblyName System.Windows.Forms
  $focused=[Windows.Automation.AutomationElement]::FocusedElement
  if(!$gear.Equals($focused)){exit 12}
  [Windows.Forms.SendKeys]::SendWait('+{F10}')
  Start-Sleep -Milliseconds 350
  $tops=[Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$maa[0].Id))
  foreach($top in $tops){$item=Find $top $name '单次运行';if($item){break}}
  if(!$item -or !$item.Current.IsEnabled){exit 12}
  if($Action -eq 'run'){InvokeItem $item}else{[Windows.Forms.SendKeys]::SendWait('{ESC}')}
 }
}catch{exit 13}
exit 0
