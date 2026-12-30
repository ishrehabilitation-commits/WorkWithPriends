Attribute VB_Name = "Team_Sheets"
Option Explicit
'**************************************************************************
' BuildTeamSheets: lays out the Team 1-4 sheets from the three schedule sheets
' (1st Med, AMU-Psych, 2nd Med). It takes the place of Run_All_Macros /
' Schedule_By_Teams for the Team sheets; those stay in the workbook untouched.
' UpdateFromWellSky runs it at the end of a clean update, and it can be run by
' itself (Alt+F8) after typing changes on the schedule sheets.
'
' Which team: column M (1-4) on the schedule sheet, as before.
' Each Team sheet, every section in room order:
'   GROUP          group = Y (column I)
'   ROOM TREATS    PT and OT, no group
'   PT ONLY / OT ONLY
'   NO PT/OT       neither on caseload (Team 4 mostly)
'   MEDICAL HOLDS  an absolute hold (Hgb < 7, K < 3.0 or > 5.5, bad ABG, flu,
'                  COVID, RSV, TB, DVT study, CT), salmon row
'   DISCHARGED     patients with a team who left the census in the last 24 h
' Columns: Patient | RM# | Physician | Code | Precautions / Diagnosis | Mobility |
'          Equip | Admit | D/C Plan
'   - New eval (no eval date in column P): light blue row, "NEW" after the name.
'   - Code: from the WellSky Code Status orders. No order = NO CODE in red, never Full.
'     "?" = the Census tab couldn't load the orders.
'   - Precautions: only the items that matter for therapy, cut at the last comma
'     that fits the column. The full text stays on the schedule sheet.
'     Second line: HOLD: <why> and the check-with-nursing flags (vitals, glucose, pain).
'   - Mobility: Hoyer / Cardiac chair, 2-person, longest gait (from the Census tab).
'   - D/C Plan: column O's codes in words (HS -> Home (spouse), NH, ...).
' The WellSky values (code, holds, flags, mobility) are kept on a very hidden sheet
' "WWP Team Data" by each update; discharges on "WWP DC Log".
'**************************************************************************

Private Const DATA_SHEET As String = "WWP Team Data"
Private Const LOG_SHEET As String = "WWP DC Log"
Private Const MAX_ROW As Long = 200
Private Const CLEAR_TO As String = "X300"
Private Const NCOL As Long = 9                     ' A:I
Private Const FONT_NAME As String = "Arial"
Private Const DC_HOURS As Double = 24
' Arial 9 pt character widths at 96 dpi, tenths of a pixel, for " " (32) to "~" (126).
Private Const CHAR_W As String = "33,33,43,67,67,107,80,23,40,40,47,70,33,40,33,33,67,67,67,67,67,67,67,67,67,67,33,33,70,70,70,67,122,80,80,87,87,80,73,93,87,33,60,80,67,100,87,93,80,93,87,80,73,87,80,113,80,80,73,33,33,33,56,67,40,67,67,60,67,67,33,67,67,27,27,60,27,100,67,67,67,67,40,60,33,67,60,87,60,60,60,40,31,40,70"

Private Const SEC_GROUP As Long = 1, SEC_ROOM As Long = 2, SEC_PT As Long = 3, SEC_OT As Long = 4
Private Const SEC_NONE As Long = 5, SEC_HOLD As Long = 6

Private lastError As String
Private dcInfo As Object       ' NameKey -> Array(mm/dd, to), from the export's dc= field
Private charW As Variant
Private rx As Object

'=== Run by itself ===========================================================
Public Sub BuildTeamSheets()
    MsgBox Mid$(BuildTeamSheetsQuiet(), 3), vbInformation, "Team sheets"
End Sub

' Builds Team 1-4 and returns a short summary (starts with two line feeds).
Public Function BuildTeamSheetsQuiet() As String
    Dim teams As Variant, t As Long, out As String, n As Long, info As Object
    Dim pats As Collection, wasCalc As Long

    Set info = LoadTeamData()
    Set pats = SchedulePatients()
    teams = Array(shTeam1, shTeam2, shTeam3, shTeam4)

    wasCalc = Application.Calculation
    Application.ScreenUpdating = False
    Application.Calculation = xlCalculationManual
    For t = 0 To 3
        n = BuildOne(teams(t), t + 1, pats, info)
        If n < 0 Then
            out = out & vbLf & "   Team " & (t + 1) & ": stopped on an error: " & lastError
        Else
            out = out & vbLf & "   Team " & (t + 1) & ": " & n & " patient(s)"
        End If
    Next t
    Application.Calculation = wasCalc
    Application.ScreenUpdating = True
    BuildTeamSheetsQuiet = vbLf & vbLf & "Team sheets:" & out
End Function

'=== Called by UpdateFromWellSky =============================================

' The export's first-line dc= field: room;name;mm/dd;to|room;name;...
Public Sub TS_SetDischarges(ByVal field As String)
    Dim items() As String, f() As String, i As Long
    Set dcInfo = CreateObject("Scripting.Dictionary")
    If field = "" Then Exit Sub
    items = Split(field, "|")
    For i = 0 To UBound(items)
        f = Split(items(i), ";")
        If UBound(f) >= 3 Then dcInfo(KeyName(f(1))) = Array(f(2), f(3))
    Next i
End Sub

' A patient left the census (not a room move). Logged only when the row had a team.
Public Sub TS_LogDischarge(ByVal nm As String, ByVal room As String, ByVal team As Variant)
    Dim ws As Worksheet, r As Long, t As Long, d As Variant, k As String
    t = Val(Trim$(team & ""))
    nm = Trim$(Replace(nm, vbLf, " "))
    If t < 1 Or t > 4 Or nm = "" Then Exit Sub
    Set ws = HiddenSheet(LOG_SHEET)
    If ws Is Nothing Then Exit Sub
    k = KeyName(nm)
    r = 2
    Do While Len(ws.Cells(r, 1).Value & "") > 0
        ' Same patient already logged in the last 3 days: keep the first entry.
        If KeyName(ws.Cells(r, 3).Value & "") = k And Now - ws.Cells(r, 1).Value < 3 Then Exit Sub
        r = r + 1
    Loop
    d = Array(Format$(Date, "mm/dd"), "")
    If Not dcInfo Is Nothing Then
        If dcInfo.Exists(k) Then d = dcInfo(k)
    End If
    ws.Cells(r, 1).Value = Now
    ws.Cells(r, 2).Value = "'" & room
    ws.Cells(r, 3).Value = nm
    ws.Cells(r, 4).Value = t
    ws.Cells(r, 5).Value = "'" & d(0)
    ws.Cells(r, 6).Value = d(1)
End Sub

' Keeps the export's Team sheet values (code, holds, flags, mobility) for BuildTeamSheets.
Public Sub TS_SaveImport(data As Object)
    Dim ws As Worksheet, k As Variant, r As Long, rec As Object
    Set ws = HiddenSheet(DATA_SHEET)
    If ws Is Nothing Then Exit Sub
    ws.Cells.ClearContents
    ws.Range("A1:G1").Value = Array("room", "name", "code", "hold", "flags", "mob", "saved " & Format$(Now, "mm/dd hh:nn"))
    r = 2
    For Each k In data.Keys
        Set rec = data(k)
        ws.Cells(r, 1).Value = "'" & k
        ws.Cells(r, 2).Value = Fld(rec, "A")
        ws.Cells(r, 3).Value = "'" & Fld(rec, "code")
        ws.Cells(r, 4).Value = "'" & Fld(rec, "hold")
        ws.Cells(r, 5).Value = "'" & Fld(rec, "flags")
        ws.Cells(r, 6).Value = "'" & Fld(rec, "mob")
        r = r + 1
    Next k
End Sub

'=== One Team sheet ==========================================================

Private Function BuildOne(ByVal ws As Worksheet, ByVal team As Long, pats As Collection, info As Object) As Long
    Dim wasProtected As Boolean, alerts As Boolean, list() As Object, n As Long, i As Long, j As Long
    Dim p As Object, tmp As Object, r As Long, sec As Long, cnt As Long, dxPx As Double
    Dim titleF As String, dateF As String

    On Error GoTo Fail
    alerts = Application.DisplayAlerts
    Application.DisplayAlerts = False
    wasProtected = ws.ProtectContents
    If wasProtected Then ws.Unprotect

    ' This team's patients, sorted by section then room.
    n = 0
    For Each p In pats
        If p("team") = team Then
            n = n + 1
            ReDim Preserve list(1 To n)
            Set list(n) = p
            Decorate p, info
        End If
    Next p
    For i = 2 To n
        For j = i To 2 Step -1
            If list(j)("sort") < list(j - 1)("sort") Then
                Set tmp = list(j): Set list(j) = list(j - 1): Set list(j - 1) = tmp
            Else
                Exit For
            End If
        Next j
    Next i

    ' Title row: keep the title and date (value or formula), put them over the new columns.
    TitleParts ws, titleF, dateF
    With ws.Range("A1:" & Replace(CLEAR_TO, "300", "1"))
        .UnMerge
        .ClearContents
    End With
    ws.Range("A1:G1").Merge
    With ws.Range("A1")
        .Formula = titleF
        .Font.Name = FONT_NAME
        .Font.Size = 20
        .Font.Bold = True
        .HorizontalAlignment = xlCenter
    End With
    ws.Range("H1:I1").Merge
    With ws.Range("H1")
        .Formula = dateF
        .Font.Name = FONT_NAME
        .Font.Size = 12
        .Font.Bold = True
        .HorizontalAlignment = xlRight
    End With

    ' Everything below the title is rebuilt.
    With ws.Range("A2:" & CLEAR_TO)
        .UnMerge
        .Clear
        .EntireRow.RowHeight = 12.75
    End With
    SetWidths ws
    dxPx = ws.Columns(5).Width * 96 / 72 - 12

    r = 2
    HeaderRow ws, r
    r = r + 1
    For sec = SEC_GROUP To SEC_HOLD
        cnt = 0
        For i = 1 To n
            If list(i)("sec") = sec Then cnt = cnt + 1
        Next i
        If cnt > 0 Then
            SectionRow ws, r, SectionName(sec) & "  (" & cnt & ")"
            r = r + 1
            For i = 1 To n
                If list(i)("sec") = sec Then
                    PatientRows ws, r, list(i), dxPx
                    r = r + 2
                End If
            Next i
        End If
    Next sec
    r = DischargeRows(ws, r, team)
    r = KeyRows(ws, r + 1)
    r = FooterRows(ws, r)

    ws.PageSetup.PrintArea = "$A$1:$I$" & (r - 1)
    If wasProtected Then ws.Protect
    Application.DisplayAlerts = alerts
    BuildOne = n
    Exit Function
Fail:
    lastError = Err.Description
    On Error Resume Next
    If wasProtected Then ws.Protect
    Application.DisplayAlerts = alerts
    BuildOne = -1
End Function

Private Sub SetWidths(ws As Worksheet)
    Dim w As Variant, i As Long
    w = Array(24, 6, 10, 6.5, 75.57, 19, 8, 6.5, 12)
    For i = 0 To NCOL - 1
        ws.Columns(i + 1).ColumnWidth = w(i)
        ws.Columns(i + 1).Hidden = False
    Next i
End Sub

Private Sub HeaderRow(ws As Worksheet, ByVal r As Long)
    With ws.Range(ws.Cells(r, 1), ws.Cells(r, NCOL))
        .Value = Array("Patient", "RM#", "Physician", "Code", "Precautions / Diagnosis   (2nd line: holds and today's flags)", _
                       "Mobility", "Equip", "Admit", "D/C Plan")
        .Font.Name = FONT_NAME: .Font.Size = 9: .Font.Bold = True
        .Interior.Color = RGB(252, 213, 180)
        .HorizontalAlignment = xlCenter: .VerticalAlignment = xlCenter: .WrapText = True
        .Borders.LineStyle = xlContinuous
    End With
    ws.Rows(r).RowHeight = 22
End Sub

Private Sub SectionRow(ws As Worksheet, ByVal r As Long, ByVal text As String)
    With ws.Range(ws.Cells(r, 1), ws.Cells(r, NCOL))
        .Merge
        .Value = text
        .Font.Name = FONT_NAME: .Font.Size = 9: .Font.Bold = True
        .Interior.Color = RGB(217, 217, 217)
        .HorizontalAlignment = xlLeft: .VerticalAlignment = xlCenter
        .Borders.LineStyle = xlContinuous
    End With
    ws.Rows(r).RowHeight = 14
End Sub

Private Sub PatientRows(ws As Worksheet, ByVal r As Long, p As Object, ByVal dxPx As Double)
    Dim c As Long, rng As Range, fill As Long, line2 As String, v As Variant
    v = Array(p("name") & IIf(p("new"), "  NEW", ""), p("room"), p("doc"), p("codeText"), _
              FitItems(p("dx"), dxPx), p("mob"), "", p("admit"), p("plan"))
    If p("sec") = SEC_HOLD Then
        fill = RGB(248, 203, 173)
    ElseIf p("new") Then
        fill = RGB(221, 235, 247)
    Else
        fill = -1
    End If
    For c = 1 To NCOL
        If c = 5 Then
            Set rng = ws.Cells(r, c)
        Else
            Set rng = ws.Range(ws.Cells(r, c), ws.Cells(r + 1, c))
            rng.Merge
        End If
        If Len(v(c - 1)) > 0 Then rng.Cells(1, 1).Value = "'" & v(c - 1)
        With rng
            .Font.Name = FONT_NAME: .Font.Size = 9
            .Font.Bold = (c = 1 Or c = 2)
            .VerticalAlignment = xlCenter
            .WrapText = (c <> 5)
            .HorizontalAlignment = IIf(c = 1 Or c = 5 Or c = 6, xlLeft, xlCenter)
            If c = 1 Or c = 5 Or c = 6 Then .IndentLevel = 1
        End With
        If c = 2 Then rng.Font.Size = 11
        With ws.Range(ws.Cells(r, c), ws.Cells(r + 1, c))
            .Borders(xlEdgeLeft).LineStyle = xlContinuous
            .Borders(xlEdgeRight).LineStyle = xlContinuous
            .Borders(xlEdgeTop).LineStyle = xlContinuous
            .Borders(xlEdgeBottom).LineStyle = xlContinuous
            If fill <> -1 Then .Interior.Color = fill
        End With
    Next c
    ' Code: DNR/DNI and a missing code stand out.
    With ws.Cells(r, 4)
        If p("code") = "NONE" Then
            .Font.Bold = True: .Font.Color = RGB(192, 0, 0)
            ws.Range(ws.Cells(r, 4), ws.Cells(r + 1, 4)).Interior.Color = RGB(255, 255, 0)
        ElseIf p("code") <> "FULL" And p("code") <> "" Then
            .Font.Bold = True: .Font.Color = RGB(160, 28, 28)
        ElseIf p("code") = "" Then
            .Font.Color = RGB(128, 128, 128)
        End If
    End With
    ' Second line of the diagnosis box: holds, then the check-with-nursing flags.
    If p("hold") <> "" Then line2 = "HOLD: " & p("hold")
    If p("flags") <> "" Then line2 = line2 & IIf(line2 = "", "", "   |   ") & p("flags")
    With ws.Cells(r + 1, 5)
        If line2 <> "" Then .Value = "'" & line2
        .Font.Name = FONT_NAME: .Font.Size = 9: .Font.Bold = True: .Font.Color = RGB(160, 28, 28)
        .HorizontalAlignment = xlLeft: .VerticalAlignment = xlCenter: .IndentLevel = 1: .WrapText = False
    End With
    ws.Cells(r, 5).VerticalAlignment = xlBottom
    ws.Cells(r, 5).Borders(xlEdgeBottom).LineStyle = xlNone
    ws.Rows(r).RowHeight = 13
    ws.Rows(r + 1).RowHeight = 13
End Sub

' Discharged in the last 24 h with this team. Returns the next free row.
Private Function DischargeRows(ws As Worksheet, ByVal r As Long, ByVal team As Long) As Long
    Dim lg As Worksheet, i As Long, dcRows As Collection, item As Variant, txt As String
    Set lg = HiddenSheet(LOG_SHEET, False)
    Set dcRows = New Collection
    If Not lg Is Nothing Then
        i = 2
        Do While Len(lg.Cells(i, 1).Value & "") > 0
            If lg.Cells(i, 4).Value = team And IsDate(lg.Cells(i, 1).Value) Then
                If (Now - lg.Cells(i, 1).Value) * 24 <= DC_HOURS Then
                    dcRows.Add Array(lg.Cells(i, 3).Value & "", lg.Cells(i, 2).Value & "", lg.Cells(i, 5).Value & "", lg.Cells(i, 6).Value & "")
                End If
            End If
            i = i + 1
        Loop
    End If
    DischargeRows = r
    If dcRows.Count = 0 Then Exit Function
    SectionRow ws, r, "DISCHARGED (last 24 h)  (" & dcRows.Count & ")"
    r = r + 1
    For Each item In dcRows
        txt = "Discharged " & item(2) & IIf(item(3) <> "", "  ->  " & item(3), "")
        With ws.Range(ws.Cells(r, 1), ws.Cells(r, NCOL))
            .Font.Name = FONT_NAME: .Font.Size = 9: .Font.Color = RGB(89, 89, 89)
            .Borders.LineStyle = xlContinuous
            .VerticalAlignment = xlCenter
        End With
        ws.Cells(r, 1).Value = "'" & item(0): ws.Cells(r, 1).IndentLevel = 1
        ws.Cells(r, 2).Value = "'" & item(1): ws.Cells(r, 2).HorizontalAlignment = xlCenter
        ws.Cells(r, 5).Value = "'" & txt: ws.Cells(r, 5).Font.Italic = True: ws.Cells(r, 5).IndentLevel = 1
        ws.Rows(r).RowHeight = 14
        r = r + 1
    Next item
    DischargeRows = r
End Function

Private Function KeyRows(ws As Worksheet, ByVal r As Long) As Long
    Dim t As Variant, fills As Variant, i As Long
    t = Array("Light blue row = new eval (no eval date yet)", _
              "Salmon row = absolute medical hold (Hgb, K, blood gas, flu/COVID/RSV/TB, DVT study, CT)", _
              "Red text = check with nursing first (BP, HR, SpO2, glucose, pain)    NO CODE = no Code Status order in WellSky: tell nursing")
    fills = Array(RGB(221, 235, 247), RGB(248, 203, 173), -1)
    For i = 0 To 2
        With ws.Range(ws.Cells(r, 1), ws.Cells(r, 5))
            .Merge
            .Value = t(i)
            .Font.Name = FONT_NAME: .Font.Size = 8
            If fills(i) <> -1 Then
                .Interior.Color = fills(i)
            Else
                .Font.Bold = True
                .Font.Color = RGB(160, 28, 28)
            End If
        End With
        r = r + 1
    Next i
    KeyRows = r + 1
End Function

' The footer under the patients on 1st Med (Teams, phone numbers), the rows Schedule_By_Teams
' copied (after the repeated RM# header, up to row 46). Those cells sit under the old columns,
' so their text is moved into this sheet's columns: old A:C -> A:D, old D -> E, old E on -> F:I.
' The Admit/D/C locations legend is left out (the D/C Plan column is in words now).
Private Function FooterRows(ws As Worksheet, ByVal r As Long) As Long
    Dim src As Worksheet, h As Long, last As Long, rr As Long, c As Long, cell As Range
    Dim slot(0 To 2) As String, k As Long, t As String, lines As Long, maxLines As Long, rng As Range, hgt As Double
    Set src = shPatientRooms
    FooterRows = r
    For h = 3 To MAX_ROW
        If UCase$(Trim$(src.Cells(h, "B").Value & "")) = "RM#" Then Exit For
    Next h
    If h > MAX_ROW Then Exit Function
    last = h + 2
    If last < 46 Then last = 46
    For c = 1 To 24
        For rr = h + 1 To last
            Set cell = src.Cells(rr, c)
            If cell.Address = cell.MergeArea.Cells(1, 1).Address Then
                t = Trim$(Replace(cell.Text & "", vbCr, ""))
                If t <> "" And Not Matches(t, "^(Legend|HA|HS|HSO|HF|SNF|NH|AR)\s*[=:(]") Then
                    k = IIf(c <= 3, 0, IIf(c = 4, 1, 2))
                    slot(k) = slot(k) & IIf(slot(k) = "", "", vbLf) & t
                End If
            End If
        Next rr
    Next c
    For k = 0 To 2
        If slot(k) <> "" Then
            lines = UBound(Split(slot(k), vbLf)) + 1
            If lines > maxLines Then maxLines = lines
            Set rng = ws.Range(ws.Cells(r, Choose(k + 1, 1, 5, 6)), ws.Cells(r, Choose(k + 1, 4, 5, 9)))
            rng.Merge
            With rng
                .Value = slot(k)
                .Font.Name = FONT_NAME
                .Font.Size = 8
                .WrapText = True
                .VerticalAlignment = xlTop
                .HorizontalAlignment = xlLeft
            End With
        End If
    Next k
    If maxLines = 0 Then Exit Function
    hgt = maxLines * 11.5
    If hgt > 400 Then hgt = 400
    ws.Rows(r).RowHeight = hgt
    FooterRows = r + 1
End Function

'=== The patients ============================================================

' Every named row with a team (M = 1-4) on the three schedule sheets.
Private Function SchedulePatients() As Collection
    Dim out As New Collection, src As Variant, ws As Worksheet, r As Long, t As Long, p As Object
    For Each src In Array(shPatientRooms, shAMUPsych, sh2ndMed)
        Set ws = src
        For r = 3 To MAX_ROW
            If UCase$(Trim$(ws.Cells(r, "B").Value & "")) = "RM#" Then Exit For
            t = Val(Trim$(ws.Cells(r, "M").Value & ""))
            If t >= 1 And t <= 4 And Len(Trim$(ws.Cells(r, "A").Value & "")) > 0 Then
                Set p = CreateObject("Scripting.Dictionary")
                p("team") = t
                p("name") = Trim$(Replace(ws.Cells(r, "A").Value & "", vbLf, " "))
                p("room") = KeyRoom(ws.Cells(r, "B").Value & "")
                p("doc") = Trim$(ws.Cells(r, "C").Value & "")
                p("dxRaw") = ws.Cells(r, "D").Value & ""
                p("ot") = UCase$(Left$(Trim$(ws.Cells(r, "F").Value & ""), 1)) = "Y"
                p("pt") = UCase$(Left$(Trim$(ws.Cells(r, "G").Value & ""), 1)) = "Y"
                p("group") = UCase$(Left$(Trim$(ws.Cells(r, "I").Value & ""), 1)) = "Y"
                p("admit") = AdmitText(ws.Cells(r, "N"))
                p("plan") = PlanText(ws.Cells(r, "O").Value & "")
                p("new") = Len(Trim$(ws.Cells(r, "P").Value & "")) = 0
                out.Add p
            End If
        Next r
    Next src
    Set SchedulePatients = out
End Function

' Adds the WellSky values, the section and the sort key.
Private Sub Decorate(p As Object, info As Object)
    Dim k As String, v As Variant
    v = Array("", "", "", "")
    k = p("room") & "|" & KeyName(p("name"))
    If info.Exists(k) Then
        v = info(k)
    ElseIf info.Exists("|" & KeyName(p("name"))) Then
        v = info("|" & KeyName(p("name")))
    End If
    p("code") = v(0): p("hold") = v(1): p("flags") = v(2): p("mob") = v(3)
    Select Case p("code")
        Case "": p("codeText") = "?"
        Case "NONE": p("codeText") = "NO CODE"
        Case Else: p("codeText") = p("code")
    End Select
    p("dx") = SmartItems(p("dxRaw"))
    If p("hold") <> "" Then
        p("sec") = SEC_HOLD
    ElseIf p("group") Then
        p("sec") = SEC_GROUP
    ElseIf p("pt") And p("ot") Then
        p("sec") = SEC_ROOM
    ElseIf p("pt") Then
        p("sec") = SEC_PT
    ElseIf p("ot") Then
        p("sec") = SEC_OT
    Else
        p("sec") = SEC_NONE
    End If
    p("sort") = p("sec") & "|" & p("room")
End Sub

Private Function SectionName(ByVal sec As Long) As String
    SectionName = Choose(sec, "GROUP", "ROOM TREATS", "PT ONLY", "OT ONLY", "NO PT/OT ON CASELOAD", "MEDICAL HOLDS")
End Function

' "WWP Team Data" -> room|NAMEKEY (and |NAMEKEY) -> Array(code, hold, flags, mob)
Private Function LoadTeamData() As Object
    Dim d As Object, ws As Worksheet, r As Long, v As Variant
    Set d = CreateObject("Scripting.Dictionary")
    Set ws = HiddenSheet(DATA_SHEET, False)
    If Not ws Is Nothing Then
        r = 2
        Do While Len(ws.Cells(r, 1).Value & "") > 0
            v = Array(ws.Cells(r, 3).Value & "", ws.Cells(r, 4).Value & "", ws.Cells(r, 5).Value & "", ws.Cells(r, 6).Value & "")
            d(UCase$(ws.Cells(r, 1).Value & "") & "|" & KeyName(ws.Cells(r, 2).Value & "")) = v
            If Not d.Exists("|" & KeyName(ws.Cells(r, 2).Value & "")) Then d("|" & KeyName(ws.Cells(r, 2).Value & "")) = v
            r = r + 1
        Loop
    End If
    Set LoadTeamData = d
End Function

'=== Text rules ==============================================================

' Column N's first line, as mm/dd ("12/18/26" -> "12/18").
Private Function AdmitText(c As Range) As String
    Dim s As String, p As Long
    If IsDate(c.Value) And Not VarType(c.Value) = vbString Then AdmitText = Format$(c.Value, "mm/dd"): Exit Function
    s = Replace(c.Value & "", vbCr, "")
    p = InStr(s, vbLf)
    If p > 0 Then s = Left$(s, p - 1)
    s = Trim$(s)
    If s Like "##/##*" Then s = Left$(s, 5)
    AdmitText = s
End Function

' Column O: line 1 = admitted from, line 2 = D/C plan, in the old codes.
' The D/C plan when it's known, else where they came from with a "?".
Private Function PlanText(ByVal s As String) As String
    Dim ln() As String, adm As String, dc As String
    s = Replace(s, vbCr, "")
    ln = Split(s & vbLf, vbLf)
    adm = Trim$(ln(0))
    If UBound(ln) >= 1 Then dc = Trim$(ln(1))
    If dc <> "" And dc <> "?" Then
        PlanText = PlaceWords(dc)
    ElseIf adm <> "" And adm <> "?" Then
        PlanText = PlaceWords(adm) & " ?"
    ElseIf adm & dc <> "" Then
        PlanText = "?"
    End If
End Function

Private Function PlaceWords(ByVal code As String) As String
    Select Case UCase$(code)
        Case "HA": PlaceWords = "Home (alone)"
        Case "HS": PlaceWords = "Home (spouse)"
        Case "HSO": PlaceWords = "Home (partner)"
        Case "HF": PlaceWords = "Home (family)"
        Case "SNF": PlaceWords = "SNF"
        Case "NH": PlaceWords = "NH"
        Case "AR": PlaceWords = "Acute rehab"
        Case Else: PlaceWords = code
    End Select
End Function

' Precautions/diagnosis -> the items that matter, in order, as a "|"-joined list.
' Falls back to every item (code status and history left out) when none match.
Private Function SmartItems(ByVal s As String) As String
    Dim parts() As String, i As Long, it As String, lab As String, keep As String, rest As String
    s = Replace(Replace(s, vbCr, ""), vbLf, ",")
    parts = Split(s, ",")
    For i = 0 To UBound(parts)
        it = Application.WorksheetFunction.Trim(parts(i))
        If it <> "" And Not Matches(it, "^(DNR|DNI|FULL CODE|CODE\b|(HX|H/O|HISTORY) OF\b)") Then
            lab = ItemLabel(it)
            If lab <> "" Then
                If InStr("|" & keep & "|", "|" & lab & "|") = 0 Then keep = keep & IIf(keep = "", "", "|") & lab
            End If
            rest = rest & IIf(rest = "", "", "|") & it
        End If
    Next i
    SmartItems = IIf(keep <> "", keep, rest)
End Function

' The short label for an item worth keeping, or "" to leave it out.
Private Function ItemLabel(ByVal it As String) As String
    If Matches(it, "seizure") Then ItemLabel = "Seizures": Exit Function
    If Matches(it, "\bHD\b|dialysis") Then
        ItemLabel = "HD"
        If Matches(it, "\((MWF|TTS|TTHS|M/W/F|T/TH/S)\)") Then ItemLabel = "HD (" & UCase$(rx.Execute(it)(0).SubMatches(0)) & ")"
        Exit Function
    End If
    If Matches(it, "wound ?vac") Then ItemLabel = "Wound vac": Exit Function
    If Matches(it, "wound|ulcer|decub|pressure inj") Then ItemLabel = "Wounds": Exit Function
    If Matches(it, "\bPEG\b|g-?tube|\bNPO\b") Then ItemLabel = IIf(Matches(it, "\bNPO\b"), "NPO", "PEG"): Exit Function
    If Matches(it, "trach") Then ItemLabel = "Trach": Exit Function
    If Matches(it, "\bvent\b|ventilator") Then ItemLabel = "Vent": Exit Function
    If Matches(it, "contracture") Then ItemLabel = "Contractures": Exit Function
    If Matches(it, "restraint") Then ItemLabel = "Restraints": Exit Function
    If Matches(it, "\bfalls?\b") Then ItemLabel = "Falls": Exit Function
    ' Kept as written:
    If Matches(it, "\bCVA\b|stroke|\bSAH\b|subarachnoid|\bTBI\b|\bICH\b|hemipar|hemipleg|aphasia|craniot") _
       Or Matches(it, "\bFX\b|fracture|ORIF|\bNWB\b|\bTDWB\b|\bPWB\b|\bWBAT\b|\bBKA\b|\bAKA\b|amput") _
       Or Matches(it, "sternal|spinal prec|hip prec|helmet|droplet|contact|airborne|isolation") _
       Or Matches(it, "AICD|pacemaker|LVAD|chest tube|drain|\bSI\b|suicid|behavior|blind|deaf|paraleg|quadrip|tetrap") Then
        ItemLabel = it
    End If
End Function

' "|"-joined items -> "a, b, c" cut at the last item that fits maxPx.
Private Function FitItems(ByVal items As String, ByVal maxPx As Double) As String
    Dim parts() As String, i As Long, s As String, t As String
    If items = "" Then Exit Function
    parts = Split(items, "|")
    For i = 0 To UBound(parts)
        t = IIf(s = "", parts(i), s & ", " & parts(i))
        If TextPx(t) > maxPx Then
            If s = "" Then s = ClipPx(parts(i), maxPx)
            Exit For
        End If
        s = t
    Next i
    FitItems = s
End Function

Private Function TextPx(ByVal s As String) As Double
    Dim i As Long, c As Long, w As Double
    If IsEmpty(charW) Then charW = Split(CHAR_W, ",")
    For i = 1 To Len(s)
        c = AscW(Mid$(s, i, 1))
        If c >= 32 And c <= 126 Then w = w + CDbl(charW(c - 32)) / 10 Else w = w + 6.7
    Next i
    TextPx = w
End Function

Private Function ClipPx(ByVal s As String, ByVal maxPx As Double) As String
    Do While Len(s) > 1 And TextPx(s & "...") > maxPx
        s = Left$(s, Len(s) - 1)
    Loop
    ClipPx = s & "..."
End Function

Private Function Matches(ByVal s As String, ByVal pattern As String) As Boolean
    If rx Is Nothing Then
        Set rx = CreateObject("VBScript.RegExp")
        rx.IgnoreCase = True
    End If
    rx.pattern = pattern
    Matches = rx.Test(s)
End Function

'=== Helpers =================================================================

' The title (first text cell) and the date (a date value, or a TODAY()/NOW() formula) in row 1.
Private Sub TitleParts(ws As Worksheet, titleF As String, dateF As String)
    Dim c As Long, cell As Range
    For c = 1 To 24
        Set cell = ws.Cells(1, c)
        If cell.Address = cell.MergeArea.Cells(1, 1).Address And Len(cell.Formula & "") > 0 Then
            If dateF = "" And (IsDate(cell.Value) Or InStr(1, cell.Formula, "TODAY", vbTextCompare) > 0 _
                               Or InStr(1, cell.Formula, "NOW", vbTextCompare) > 0) And Not VarType(cell.Value) = vbString Then
                dateF = cell.Formula
            ElseIf titleF = "" Then
                titleF = cell.Formula
            End If
        End If
    Next c
    If titleF = "" Then titleF = "LTAC THERAPY SCHEDULE - " & UCase$(ws.Name)
    If dateF = "" Then dateF = "=TODAY()"
End Sub

' A very hidden helper sheet, made when missing (create = False: Nothing when missing).
Private Function HiddenSheet(ByVal nm As String, Optional ByVal create As Boolean = True) As Worksheet
    Dim sh As Worksheet
    On Error Resume Next
    Set sh = ThisWorkbook.Worksheets(nm)
    On Error GoTo 0
    If sh Is Nothing And create Then
        On Error Resume Next
        Set sh = ThisWorkbook.Worksheets.Add(After:=ThisWorkbook.Worksheets(ThisWorkbook.Worksheets.Count))
        If Not sh Is Nothing Then
            sh.Name = nm
            If nm = LOG_SHEET Then sh.Range("A1:F1").Value = Array("logged", "room", "name", "team", "dc date", "to")
            sh.Visible = xlSheetVeryHidden
        End If
        On Error GoTo 0
    End If
    Set HiddenSheet = sh
End Function

Private Function Fld(rec As Object, ByVal nm As String) As String
    If rec.Exists(nm) Then Fld = rec(nm)
End Function

Private Function KeyRoom(ByVal b As String) As String
    Dim p As Long
    b = Replace(b, vbCr, "")
    p = InStr(b, vbLf)
    If p > 0 Then b = Left$(b, p - 1)
    KeyRoom = UCase$(Trim$(b))
End Function

' "Smith, John A (64M)" -> "SMITH|JOHN" (same as NameKey in WellSky_Import_)
Private Function KeyName(ByVal n As String) As String
    Dim p As Long, last As String, first As String
    p = InStr(n, "(")
    If p > 0 Then n = Left$(n, p - 1)
    n = UCase$(Trim$(Replace(Replace(n, """", " "), vbLf, " ")))
    p = InStr(n, ",")
    If p = 0 Then KeyName = n: Exit Function
    last = Trim$(Left$(n, p - 1))
    first = Trim$(Mid$(n, p + 1))
    p = InStr(first, " ")
    If p > 0 Then first = Left$(first, p - 1)
    KeyName = last & "|" & first
End Function
