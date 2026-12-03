using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public sealed class ScreenColorLens : Form
{
    [DllImport("user32.dll")]
    static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);

    const int Side = 7, Cell = 15, PaddingPx = 6;
    readonly Bitmap pixels = new Bitmap(Side, Side);
    readonly Timer timer = new Timer { Interval = 32 };
    string selected;

    ScreenColorLens()
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(Side * Cell + 2 * PaddingPx, 138);
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        BackColor = Color.FromArgb(32,38,51);
        Cursor = Cursors.Cross;
        Place(Cursor.Position);
        timer.Tick += delegate { UpdatePreview(); };
    }

    void Place(Point p)
    {
        Rectangle area = Screen.FromPoint(p).Bounds;
        int x = p.X + 22, y = p.Y + 22;
        if (x + Width > area.Right) x = p.X - Width - 22;
        if (y + Height > area.Bottom) y = p.Y - Height - 22;
        Location = new Point(Math.Max(area.Left,x), Math.Max(area.Top,y));
    }

    void ReadPixels(Point p)
    {
        Rectangle region = new Rectangle(p.X - Side/2, p.Y - Side/2, Side, Side);
        using (Graphics g = Graphics.FromImage(pixels))
        {
            g.Clear(BackColor);
            Rectangle visible = Rectangle.Intersect(region, Screen.FromPoint(p).Bounds);
            if (!visible.IsEmpty)
                g.CopyFromScreen(visible.Location, new Point(visible.X-region.X,visible.Y-region.Y), visible.Size);
        }
    }

    void UpdatePreview()
    {
        Point p = Cursor.Position;
        Place(p);
        ReadPixels(p);
        Invalidate();
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        SetWindowDisplayAffinity(Handle, 0x11);
        Activate();
        Capture = true;
        UpdatePreview();
        timer.Start();
    }

    static string Hex(Color color)
    {
        return String.Format("#{0:x2}{1:x2}{2:x2}",color.R,color.G,color.B);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics;
        for (int y=0; y<Side; y++)
            for (int x=0; x<Side; x++)
                using (var brush = new SolidBrush(pixels.GetPixel(x,y)))
                    g.FillRectangle(brush,PaddingPx+x*Cell,PaddingPx+y*Cell,Cell,Cell);
        int mid = PaddingPx + Side/2 * Cell;
        g.DrawRectangle(Pens.Black,mid-1,mid-1,Cell+1,Cell+1);
        g.DrawRectangle(Pens.White,mid,mid,Cell-1,Cell-1);
        Color center = pixels.GetPixel(Side/2,Side/2);
        using (var brush = new SolidBrush(center)) g.FillRectangle(brush,10,116,17,16);
        g.DrawRectangle(Pens.Silver,10,116,17,16);
        TextRenderer.DrawText(g,Hex(center).ToUpperInvariant(),SystemFonts.MessageBoxFont,
            new Rectangle(32,113,80,22),Color.White,TextFormatFlags.VerticalCenter);
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button == MouseButtons.Left)
        {
            ReadPixels(PointToScreen(e.Location));
            selected = Hex(pixels.GetPixel(Side/2,Side/2));
        }
        Close();
    }

    protected override void OnKeyDown(KeyEventArgs e)
    {
        if (e.KeyCode == Keys.Escape) Close();
        else base.OnKeyDown(e);
    }

    protected override void OnMouseCaptureChanged(EventArgs e)
    {
        base.OnMouseCaptureChanged(e);
        if (!Capture && Visible && !Disposing) BeginInvoke(new Action(Close));
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) {timer.Dispose(); pixels.Dispose();}
        base.Dispose(disposing);
    }

    public static string Pick()
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        using (var lens = new ScreenColorLens())
        {
            Application.Run(lens);
            return lens.selected;
        }
    }
}
