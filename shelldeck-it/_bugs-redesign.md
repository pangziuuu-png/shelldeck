# Display bugs reported during the redesign (fix after all stages)

1. 2026-11-30, v0.34.0: the 设置 page is drawn on top of the 局域网传输 page (two rail panels
   visible at once; only 局域网传输 is in the tab bar). Screenshot:
   C:\Users\Administrator\.lark-channel\profiles\claude\media\d18fc0cd10e9ca312425bcc4af012af47b55867e21f59ef4561db2c2c292f7c2.jpg
   Likely: a closed rail panel's pane stays in the DOM / stays .on after openPanel replaces it.
   FIXED 0.37.2: cause was lock() leaving panes in panesEl (reused after unlock). shot67 covers it.
