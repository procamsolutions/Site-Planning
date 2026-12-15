; Uninstalling keeps settings, the license sign-in and recovery copies of unsaved projects unless
; the person chooses to remove them. Updates and silent uninstalls never ask and keep everything.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    IfSilent auvren_keep_data
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also remove your Auvren settings, sign-in and recovery copies of unsaved projects?$\r$\n$\r$\nYour saved .camplan project files are never removed." IDNO auvren_keep_data
      RMDir /r "$APPDATA\Auvren"
    auvren_keep_data:
  ${endIf}
!macroend
